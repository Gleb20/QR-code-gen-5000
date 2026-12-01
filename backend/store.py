"""SQL storage shared by HTTP handlers and redirect counting."""

import re
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from secrets import token_urlsafe

from fastapi import HTTPException
from sqlalchemy import (JSON, Column, Date, ForeignKey, Integer, MetaData, String, Table, Text,
                        UniqueConstraint, create_engine, event, func, select, text)
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from models import destination, digest

meta = MetaData()
projects = Table('qr_projects', meta,
    Column('id', String(16), primary_key=True), Column('name', Text, nullable=False),
    Column('target_url', Text, nullable=False), Column('fields', JSON, nullable=False),
    Column('created_at', String(40), nullable=False), Column('request_id', String(36), unique=True, nullable=False),
    Column('request_hash', String(64), nullable=False))
codes = Table('qr_codes', meta,
    Column('id', String(16), primary_key=True), Column('project_id', ForeignKey(projects.c.id), nullable=False),
    Column('name', Text, nullable=False), Column('tags', JSON, nullable=False), Column('field_labels', JSON, nullable=False),
    Column('tag_hash', String(64), nullable=False), Column('position', Integer, nullable=False),
    UniqueConstraint('project_id', 'tag_hash'), UniqueConstraint('project_id', 'position'))
visits = Table('qr_visits_daily', meta,
    Column('code_id', ForeignKey(codes.c.id), primary_key=True), Column('day', Date, primary_key=True),
    Column('count', Integer, nullable=False))
MOSCOW = timezone(timedelta(hours=3))


def day_in_moscow():
    return datetime.now(MOSCOW).date()


class Store:
    def __init__(self, database_url, qr_base):
        self.engine = create_engine(database_url, pool_pre_ping=True)
        self.sqlite = self.engine.dialect.name == 'sqlite'
        self.insert = sqlite_insert if self.sqlite else pg_insert
        self.qr_base = qr_base.rstrip('/') + '/#/'
        if self.sqlite:
            @event.listens_for(self.engine, 'connect')
            def configure(connection, _):
                connection.execute('PRAGMA foreign_keys = ON')
                connection.execute('PRAGMA busy_timeout = 15000')

    def initialize(self):
        with self.engine.begin() as conn:
            if not self.sqlite:
                conn.execute(text('SELECT pg_advisory_xact_lock(651025004)'))
            meta.create_all(conn)

    @contextmanager
    def transaction(self, write=False):
        with self.engine.begin() as conn:
            if self.sqlite:
                conn.exec_driver_sql('BEGIN IMMEDIATE' if write else 'BEGIN')
            elif not write:
                conn.exec_driver_sql('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
            yield conn

    def project(self, conn, project_id, lock=False):
        query = select(projects).where(projects.c.id == project_id)
        if lock:
            query = query.with_for_update()
        row = conn.execute(query).mappings().one_or_none()
        if row is None:
            raise HTTPException(404, 'Проект не найден')
        return row

    def output(self, conn, project):
        all_codes = conn.execute(select(codes).where(codes.c.project_id == project['id']).order_by(codes.c.position)).mappings()
        rendered = [self.code_data(project, code) for code in all_codes]
        return {key: project[key] for key in ('id', 'name', 'target_url', 'created_at', 'fields')} | {'codes': rendered, 'qr_count': len(rendered)}

    def code_data(self, project, code):
        stem = re.sub(r'[^\w-]+', '_', code['name'], flags=re.UNICODE).strip('_-')[:80] or 'qr'
        target = destination(project['target_url'], code['tags'])
        if len(target.encode('utf-16le')) > 8000:
            raise HTTPException(422, 'Итоговая ссылка с метками слишком длинная для Excel. Сократите её до 4000 символов.')
        stem = stem.encode('utf-8')[:160].decode('utf-8', errors='ignore')
        return {'id': code['id'], 'name': code['name'], 'filename': f"{stem}-{code['id']}.svg", 'tags': code['tags'],
                'field_labels': code['field_labels'], 'qr_url': self.qr_base + project['id'] + '/' + code['id'],
                'target_url': target}

    def list_projects(self, conn):
        columns = [projects.c[key] for key in ('id', 'name', 'target_url', 'created_at')]
        rows = conn.execute(select(*columns, func.count(codes.c.id).label('qr_count')).select_from(
            projects.outerjoin(codes)).group_by(*columns).order_by(projects.c.created_at.desc(), projects.c.id))
        return rows.mappings().all()

    def create(self, data):
        fingerprint = digest(data.model_dump(mode='json', exclude={'request_id'}))
        with self.transaction(write=True) as conn:
            project_id = token_urlsafe(9)
            conn.execute(self.insert(projects).values(id=project_id, name=data.name, target_url=data.target_url,
                created_at=datetime.now(timezone.utc).isoformat(), fields=[field.model_dump() for field in data.fields],
                request_id=str(data.request_id), request_hash=fingerprint).on_conflict_do_nothing(index_elements=['request_id']))
            row = conn.execute(select(projects).where(projects.c.request_id == str(data.request_id)).with_for_update()).mappings().one()
            if row['request_hash'] != fingerprint:
                raise HTTPException(409, 'Этот запрос уже использовался для другого проекта')
            if row['id'] == project_id:
                self.append(conn, row, data.codes)
            return self.output(conn, row)

    def append(self, conn, project, batch):
        old = conn.execute(select(codes.c.tag_hash).where(codes.c.project_id == project['id'])).scalars().all()
        known = set(old)
        fields = {field['key']: field['label'] for field in project['fields']}
        new_codes = []
        for code in batch:
            tags = {key: tag.model_dump() for key, tag in code.tags.items()}
            if tags.keys() - fields.keys():
                raise HTTPException(422, 'В сочетании есть поле, которого нет в конструкторе')
            identity = digest({key: tag['value'] for key, tag in tags.items()})
            if identity in known:
                continue
            known.add(identity)
            new_codes.append(dict(id=token_urlsafe(9), project_id=project['id'], name=code.name, tags=tags,
                                  field_labels={key: fields[key] for key in tags}, tag_hash=identity, position=len(known)))
        if len(known) > 2000:
            raise HTTPException(422, 'В проекте может быть до 2000 QR-кодов')
        if new_codes:
            conn.execute(codes.insert(), new_codes)

    def change(self, project_id, update, batch=None):
        with self.transaction(write=True) as conn:
            project = self.project(conn, project_id, lock=True)
            if update:
                conn.execute(projects.update().where(projects.c.id == project_id).values(**update))
                project = self.project(conn, project_id)
            if batch:
                self.append(conn, project, batch)
            return self.output(conn, project)

    def find_code(self, conn, project_id, code_id):
        row = conn.execute(select(codes, projects.c.target_url).join(projects).where(codes.c.id == code_id,
                           codes.c.project_id == project_id)).mappings().one_or_none()
        if row is None:
            raise HTTPException(404, 'QR-код не найден')
        return self.code_data({'target_url': row['target_url'], 'id': project_id}, row)

    def count(self, conn, code_id):
        stmt = self.insert(visits).values(code_id=code_id, day=day_in_moscow(), count=1)
        conn.execute(stmt.on_conflict_do_update(index_elements=['code_id', 'day'], set_={'count': visits.c.count + 1}))

    def statistics(self, conn, project_id, begin, end):
        project = self.output(conn, self.project(conn, project_id))
        if begin and end and begin > end:
            raise HTTPException(422, 'Начало периода должно быть раньше окончания')
        by_code = {c['id']: 0 for c in project['codes']}
        by_day = {}
        query = select(visits).join(codes).where(codes.c.project_id == project_id)
        if begin:
            query = query.where(visits.c.day >= begin)
        if end:
            query = query.where(visits.c.day <= end)
        for visit in conn.execute(query).mappings():
            by_code[visit['code_id']] += visit['count']
            day = visit['day']
            by_day[day] = by_day.get(day, 0) + visit['count']
        start_day = begin or min([datetime.fromisoformat(project['created_at']).astimezone(MOSCOW).date(), *by_day])
        end_day = end or max([day_in_moscow(), *by_day])
        if 0 <= (end_day - start_day).days <= 730:
            for i in range((end_day - start_day).days + 1):
                by_day.setdefault(start_day + timedelta(days=i), 0)
        field_names = {f['key']: f['label'] for f in project['fields']}
        amounts = {}
        for code in project['codes']:
            for key, tag in code['tags'].items():
                field_names.setdefault(key, code['field_labels'][key])
                values = amounts.setdefault(key, {})
                value = values.setdefault(tag['value'], {**tag, 'count': 0})
                value['count'] += by_code[code['id']]
        return {'total': sum(by_code.values()), 'days': [{'date': day, 'count': by_day[day]} for day in sorted(by_day)],
                'fields': [{'key': key, 'label': label, 'values': sorted(amounts.get(key, {}).values(),
                            key=lambda v: (-v['count'], v['label']))} for key, label in field_names.items()],
                'codes': [{'id': c['id'], 'name': c['name'], 'count': by_code[c['id']]} for c in project['codes']]}
