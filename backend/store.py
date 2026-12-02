"""Transactional storage for projects, immutable QR records and scan buckets."""

import re
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from secrets import token_urlsafe

from fastapi import HTTPException
from sqlalchemy import (JSON, BigInteger, Boolean, Column, Date, ForeignKey, Integer, LargeBinary, MetaData, String, Table,
                        Text, UniqueConstraint, create_engine, event, func, select, text)
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from models import destination, digest
from tree import Tree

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
hours = Table('qr_visits_hourly', meta,
    Column('code_id', ForeignKey(codes.c.id), primary_key=True), Column('day', Date, primary_key=True),
    Column('hour', Integer, primary_key=True), Column('count', Integer, nullable=False))
trees = Table('qr_project_trees', meta,
    Column('project_id', ForeignKey(projects.c.id), primary_key=True), Column('nodes', JSON, nullable=False),
    Column('active_count', Integer, nullable=False))
previews = Table('qr_project_previews', meta,
    Column('project_id', ForeignKey(projects.c.id), primary_key=True), Column('version', String(16), nullable=False),
    Column('manual_name', Boolean, nullable=False), Column('state', String(12), nullable=False),
    Column('lease_until', BigInteger, nullable=False), Column('image', LargeBinary), Column('source_url', Text, nullable=False))
MOSCOW = timezone(timedelta(hours=3))


def now_in_moscow():
    return datetime.now(MOSCOW)


def fallback_name(url):
    return url.partition('://')[2].rstrip('/')[:180]


def preview_info(project_id, row):
    url = f"/projects/{project_id}/preview.jpg?v={row['version']}" if row['has_image'] else None
    return {'preview_url': url, 'preview_status': row['state']}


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
        with self.transaction(write=True) as conn:
            if not self.sqlite:
                conn.execute(text('SELECT pg_advisory_xact_lock(651025004)'))
            meta.create_all(conn)
            # Migration is additive, repeatable and atomic. Legacy IDs, filenames,
            # placement values, ordering and the daily counters are untouched.
            for project in conn.execute(select(projects).order_by(projects.c.id).with_for_update()).mappings().all():
                nodes = conn.execute(select(trees.c.nodes).where(trees.c.project_id == project['id'])).scalar_one_or_none()
                if nodes is None:
                    self.bootstrap(conn, project)
                    continue
                # The previous release can run during rollback. Import only QR
                # records it added and retain the already established tree.
                tree = Tree(nodes)
                assigned = {n['code_id'] for n in nodes if n['code_id']}
                earlier = conn.execute(select(codes.c.id).where(codes.c.project_id == project['id'])).scalars().all()
                missing = set(earlier) - assigned
                if missing:
                    fields = [f['key'] for f in project['fields']]
                    for code in self.all_codes(conn, project['id']):
                        if code['id'] in missing:
                            tree.attach_existing(code, fields)
                    self.save_tree(conn, project, tree)
                conn.execute(previews.update().where(previews.c.project_id == project['id'],
                    previews.c.source_url != project['target_url']).values(source_url=project['target_url'],
                    state='pending', lease_until=0, version=token_urlsafe(8), image=None, manual_name=True))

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

    def tree(self, conn, project_id):
        return Tree(conn.execute(select(trees.c.nodes).where(trees.c.project_id == project_id)).scalar_one())

    def all_codes(self, conn, project_id):
        return conn.execute(select(codes).where(codes.c.project_id == project_id).order_by(codes.c.position)).mappings().all()

    def bootstrap(self, conn, project, manual_name=True):
        tree = Tree()
        keys = [field['key'] for field in project['fields']]
        for code in self.all_codes(conn, project['id']):
            tree.attach_existing(code, keys)
        conn.execute(trees.insert().values(project_id=project['id'], nodes=tree.nodes, active_count=0))
        conn.execute(previews.insert().values(project_id=project['id'], version=token_urlsafe(8),
                    state='pending', lease_until=0, manual_name=manual_name, source_url=project['target_url']))
        self.save_tree(conn, project, tree)

    def save_tree(self, conn, project, tree):
        eligible = list(tree.eligible())
        missing = [node for node in eligible if node['code_id'] is None]
        if missing:
            # Assign codes only to printable nodes. An intermediate imported
            # prefix first receives its own QR if it later becomes a leaf.
            last_position = conn.execute(select(func.max(codes.c.position)).where(codes.c.project_id == project['id'])).scalar_one() or 0
            if last_position + len(missing) > 2001:
                raise HTTPException(422, 'В проекте может быть до 2000 QR-кодов с метками')
            used_hashes = set(conn.execute(select(codes.c.tag_hash).where(codes.c.project_id == project['id'])).scalars())
            batch = []
            for offset, node in enumerate(missing, 1):
                path = tree.path(node)
                tags = {n['key']: {'label': n['label'], 'value': n['value']} for n in path}
                labels = {n['key']: n['field_label'] for n in path}
                node['code_id'] = token_urlsafe(9)
                name = ' · '.join(n['label'] for n in path) or project['name']
                identity = digest({n['key']: n['value'] for n in path})
                if identity in used_hashes:
                    # Equal UTM sets reached in different orders can represent
                    # distinct tree branches, each with its own scan history.
                    identity = digest({'tree_node': node['id']})
                used_hashes.add(identity)
                batch.append(dict(id=node['code_id'], project_id=project['id'], name=name[:180], tags=tags,
                                  field_labels=labels, tag_hash=identity, position=last_position + offset))
            conn.execute(codes.insert(), batch)
        conn.execute(trees.update().where(trees.c.project_id == project['id']).values(nodes=tree.nodes, active_count=len(eligible)))

    def output(self, conn, project):
        rendered = [self.code_data(project, code) for code in self.all_codes(conn, project['id'])]
        tree = self.tree(conn, project['id'])
        preview = conn.execute(select(previews.c.state, previews.c.version, previews.c.image.is_not(None).label('has_image'))
                               .where(previews.c.project_id == project['id'])).mappings().one()
        basics = {key: project[key] for key in ('id', 'name', 'target_url', 'created_at', 'fields')}
        return {**basics, **preview_info(project['id'], preview), 'codes': rendered,
                'tree': tree.output(), 'qr_count': sum(1 for _ in tree.eligible())}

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
        query = select(*columns, trees.c.active_count.label('qr_count'), previews.c.state, previews.c.version,
                       previews.c.image.is_not(None).label('has_image')).select_from(projects.join(trees).join(previews)).order_by(
                           projects.c.created_at.desc(), projects.c.id)
        result = []
        for row in conn.execute(query).mappings():
            result.append({k: row[k] for k in ('id', 'name', 'target_url', 'created_at', 'qr_count')} | preview_info(row['id'], row))
        return result

    def create(self, data):
        fingerprint = digest(data.model_dump(mode='json', exclude={'request_id'}))
        with self.transaction(write=True) as conn:
            project_id = token_urlsafe(9)
            conn.execute(self.insert(projects).values(id=project_id, name=data.name or fallback_name(data.target_url), target_url=data.target_url,
                created_at=datetime.now(timezone.utc).isoformat(), fields=[field.model_dump() for field in data.fields],
                request_id=str(data.request_id), request_hash=fingerprint).on_conflict_do_nothing(index_elements=['request_id']))
            row = conn.execute(select(projects).where(projects.c.request_id == str(data.request_id)).with_for_update()).mappings().one()
            if row['request_hash'] != fingerprint:
                raise HTTPException(409, 'Этот запрос уже использовался для другого проекта')
            if row['id'] == project_id:
                self.append_legacy(conn, row, data.codes)
                self.bootstrap(conn, row, manual_name=data.name is not None)
            return self.output(conn, row)

    def append_legacy(self, conn, project, batch):
        if not batch:
            return []
        rows = self.all_codes(conn, project['id'])
        def values_key(tags):
            return digest({k: t['value'] for k, t in tags.items()})
        known = {values_key(c['tags']) for c in rows}
        fields = {field['key']: field['label'] for field in project['fields']}
        new_codes = []
        for code in batch:
            tags = {key: tag.model_dump() for key, tag in code.tags.items()}
            if tags.keys() - fields.keys():
                raise HTTPException(422, 'В сочетании есть поле, которого нет в конструкторе')
            identity = values_key(tags)
            if identity in known:
                continue
            known.add(identity)
            new_codes.append(dict(id=token_urlsafe(9), project_id=project['id'], name=code.name, tags=tags,
                                  field_labels={key: fields[key] for key in tags}, tag_hash=identity, position=len(rows) + len(new_codes) + 1))
        if len(rows) + len(new_codes) > 2001:
            raise HTTPException(422, 'В проекте может быть до 2000 QR-кодов с метками')
        if new_codes:
            conn.execute(codes.insert(), new_codes)
        return new_codes

    def change(self, project_id, update, batch=None):
        with self.transaction(write=True) as conn:
            project = self.project(conn, project_id, lock=True)
            if update:
                meta_update = {}
                if 'name' in update:
                    meta_update['manual_name'] = True
                if 'target_url' in update and update['target_url'] != project['target_url']:
                    meta_update.update(source_url=update['target_url'], state='pending', lease_until=0, version=token_urlsafe(8), image=None)
                    manual = conn.execute(select(previews.c.manual_name).where(previews.c.project_id == project_id)).scalar_one()
                    if not manual and 'name' not in update:
                        update['name'] = fallback_name(update['target_url'])
                if meta_update:
                    conn.execute(previews.update().where(previews.c.project_id == project_id).values(**meta_update))
                conn.execute(projects.update().where(projects.c.id == project_id).values(**update))
                project = self.project(conn, project_id)
            if batch:
                tree = self.tree(conn, project_id)
                keys = [f['key'] for f in project['fields']]
                for code in self.append_legacy(conn, project, batch):
                    tree.attach_existing(code, keys)
                self.save_tree(conn, project, tree)
            return self.output(conn, project)

    def edit_tree(self, project_id, data, node_id=None):
        with self.transaction(write=True) as conn:
            project = self.project(conn, project_id, lock=True)
            tree = self.tree(conn, project_id)
            if node_id is None:
                parent = tree.get(data.parent_id)
                path = tree.path(parent)
                if any(n['archived'] for n in path):
                    raise HTTPException(409, 'Сначала восстановите ветку')
                if len(path) >= 24 or any(n['key'] == data.key for n in path):
                    raise HTTPException(422, 'Каждый из максимум 24 параметров может встречаться в пути один раз')
                for tag in data.values:
                    child = tree.child(parent, data.key, data.field_label, tag.model_dump())
                    if child['archived']:
                        raise HTTPException(409, 'Такое значение уже есть в архиве. Восстановите его.')
            else:
                node = tree.get(node_id)
                if node is tree.root:
                    raise HTTPException(422, 'Корневой QR всегда входит в проект')
                update = data.model_dump(exclude_none=True)
                node.update(update)
                if 'label' in update or 'field_label' in update:
                    descendants = tree.scope(node_id)
                    for code in self.all_codes(conn, project_id):
                        if code['id'] in descendants:
                            key = node['key']
                            tags = code['tags']
                            tags[key]['label'] = node['label']
                            labels = {**code['field_labels'], key: node['field_label']}
                            conn.execute(codes.update().where(codes.c.id == code['id']).values(tags=tags, field_labels=labels))
            self.save_tree(conn, project, tree)
            return self.output(conn, project)

    def find_code(self, conn, project_id, code_id):
        row = conn.execute(select(codes, projects.c.target_url).join(projects).where(codes.c.id == code_id,
                           codes.c.project_id == project_id)).mappings().one_or_none()
        if row is None:
            raise HTTPException(404, 'QR-код не найден')
        return self.code_data({'target_url': row['target_url'], 'id': project_id}, row)

    def count(self, conn, code_id):
        moment = now_in_moscow()
        for table, keys in [(visits, {'code_id': code_id, 'day': moment.date()}),
                            (hours, {'code_id': code_id, 'day': moment.date(), 'hour': moment.hour})]:
            stmt = self.insert(table).values(**keys, count=1)
            conn.execute(stmt.on_conflict_do_update(index_elements=list(keys), set_={'count': table.c.count + 1}))

    def statistics(self, conn, project_id, begin, end, node_id=None, exact=False):
        project = self.project(conn, project_id)
        tree = self.tree(conn, project_id)
        code_ids = tree.scope(node_id, exact)
        scoped = [c for c in self.all_codes(conn, project_id) if c['id'] in code_ids]
        if begin and end and begin > end:
            raise HTTPException(422, 'Начало периода должно быть раньше окончания')
        by_code = {c['id']: 0 for c in scoped}
        by_day = {}

        def in_period(query, table):
            query = query.join(codes).where(codes.c.project_id == project_id)
            if begin:
                query = query.where(table.c.day >= begin)
            if end:
                query = query.where(table.c.day <= end)
            if node_id is not None or exact:
                query = query.where(table.c.code_id.in_(code_ids))
            return query

        for visit in conn.execute(in_period(select(visits), visits)).mappings():
            by_code[visit['code_id']] += visit['count']
            day = visit['day']
            by_day[day] = by_day.get(day, 0) + visit['count']
        hour_query = select(hours.c.day.label('date'), hours.c.hour, func.sum(hours.c.count).label('count'))
        hour_query = in_period(hour_query, hours).group_by(hours.c.day, hours.c.hour).order_by(hours.c.day, hours.c.hour)
        bucket_hours = [dict(row) for row in conn.execute(hour_query).mappings()]
        start_day = begin or min([datetime.fromisoformat(project['created_at']).astimezone(MOSCOW).date(), *by_day])
        end_day = end or max([now_in_moscow().date(), *by_day])
        if 0 <= (end_day - start_day).days <= 730:
            for i in range((end_day - start_day).days + 1):
                by_day.setdefault(start_day + timedelta(days=i), 0)
        field_names = {f['key']: f['label'] for f in project['fields']}
        amounts = {}
        for code in scoped:
            for key, tag in code['tags'].items():
                field_names.setdefault(key, code['field_labels'][key])
                values = amounts.setdefault(key, {})
                value = values.setdefault(tag['value'], {**tag, 'count': 0})
                value['count'] += by_code[code['id']]
        total = sum(by_code.values())
        return {'total': total, 'hours': bucket_hours, 'hourly_missing': total - sum(h['count'] for h in bucket_hours),
                'days': [{'date': day, 'count': by_day[day]} for day in sorted(by_day)],
                'fields': [{'key': key, 'label': label, 'values': sorted(amounts.get(key, {}).values(),
                            key=lambda v: (-v['count'], v['label']))} for key, label in field_names.items()],
                'codes': [{'id': c['id'], 'name': c['name'], 'count': by_code[c['id']]} for c in scoped]}
