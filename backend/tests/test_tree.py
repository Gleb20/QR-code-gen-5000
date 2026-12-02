from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from io import BytesIO
from uuid import uuid4
from zipfile import ZipFile

import pytest
from PIL import Image
from sqlalchemy import select

import store
from metadata import Preview
from models import digest
from preview_queue import PreviewQueue
from test_api import client


def project(client, **options):
    res = client.post('/projects', json={'target_url': 'https://example.org/campaign', 'request_id': str(uuid4()), **options})
    assert res.status_code == 201, res.text
    return res.json()


def branch(client, pid, parent, key, values):
    res = client.post(f'/projects/{pid}/tree', json={'parent_id': parent['id'], 'key': key,
                      'field_label': key.upper(), 'values': [{'label': v.upper(), 'value': v} for v in values]})
    assert res.status_code == 200, res.text
    return res.json()


def archive_names(client, prefix, params=None):
    res = client.get(prefix + '/archive.zip', params=params)
    assert res.status_code == 200, res.text[:300] if not res.is_success else ''
    return ZipFile(BytesIO(res.content)).namelist()


def test_branch_history_downloads_and_hour_precision(client, monkeypatch):
    p = project(client)
    pid = p['id']
    root = p['tree'][0]
    path = '/projects/' + pid
    assert p['name'] == 'example.org/campaign' and root['code_id'] == p['codes'][0]['id']
    assert root['parent_id'] is None and p['qr_count'] == 1
    p = branch(client, pid, root, 'utm_source', ['airport', 'station'])
    airport, station = p['tree'][1:]
    assert airport['value'] == 'airport'
    old = next(c for c in p['codes'] if c['id'] == airport['code_id'])
    p = branch(client, pid, airport, 'utm_medium', ['screen'])
    screen = p['tree'][2]
    assert p['qr_count'] == 3 and len(p['codes']) == 4
    assert old['id'] not in ' '.join(archive_names(client, path))
    assert screen['code_id'] in ' '.join(archive_names(client, path, {'node_id': airport['id']}))
    assert root['code_id'] not in ' '.join(archive_names(client, path, {'node_id': airport['id']}))
    for code in p['codes']:
        url = f"{path}/codes/{code['id']}.png"
        photo = client.get(url + '?inline=true')
        assert photo.headers['content-disposition'].startswith('inline;')
        image = Image.open(BytesIO(photo.content))
        assert image.format == 'PNG' and 940 <= image.width <= 1024 and image.width == image.height
        assert client.get(url).headers['content-disposition'].startswith('attachment;')
    d = date(2026, 12, 2)
    db = client.app.state.store
    # A legacy aggregate predates hourly scanning; its time must stay unknown.
    with db.transaction(write=True) as conn:
        conn.execute(store.visits.insert().values(code_id=airport['code_id'], day=d, count=5))
    for hour, node in [(0, root), (12, airport), (19, screen), (19, screen), (23, station)]:
        monkeypatch.setattr(store, 'now_in_moscow', lambda hour=hour: datetime(2026,12,2,hour,59,tzinfo=store.MOSCOW))
        assert client.get(f"/r/{pid}/{node['code_id']}").status_code == 302
    def report(node, scope='subtree'):
        return client.get(path + '/stats', params={'node_id': node['id'], 'scope': scope, 'date_from': d, 'date_to': d}).json()
    result = report(airport)
    assert result['total'] == 8 and result['hours'] == [{'date': str(d), 'hour': 12, 'count': 1}, {'date': str(d), 'hour': 19, 'count': 2}]
    assert result['hourly_missing'] == 5
    assert report(root)['total'] == 10 and report(root, 'exact')['total'] == 1 and report(airport, 'exact')['total'] == 6
    res = client.patch(path + '/tree/' + screen['id'], json={'archived': True})
    assert res.json()['qr_count'] == 3
    assert old['id'] in ' '.join(archive_names(client, path)) and screen['code_id'] not in ' '.join(archive_names(client, path))
    assert client.head(f"/r/{pid}/{screen['code_id']}").status_code == 302 and report(airport)['total'] == 8
    restored = client.patch(path + '/tree/' + screen['id'], json={'archived': False, 'label': 'Экран'}).json()
    assert next(c for c in restored['codes'] if c['id'] == screen['code_id'])['tags']['utm_medium']['label'] == 'Экран'
    assert client.get(path+'/tree').json() == restored['tree']
    assert client.patch(path+'/tree/'+root['id'], json={'archived': True}).status_code == 422


def test_independent_order_and_idempotent_concurrent_append(client):
    p = project(client)
    pid, root = p['id'], p['tree'][0]
    first = branch(client,pid,root,'utm_source',['s'])['tree'][-1]
    second = branch(client,pid,root,'utm_content',['c'])['tree'][-1]
    with ThreadPoolExecutor(5) as pool:
        results = list(pool.map(lambda _: branch(client,pid,first,'utm_content',['c']), range(5)))
    assert all(len(p['tree']) == 4 for p in results)
    p = branch(client,pid,second,'utm_source',['s'])
    leaves = [node for node in p['tree'] if node['parent_id'] in (first['id'], second['id'])]
    assert len({n['code_id'] for n in leaves}) == 2
    assert p['qr_count'] == 3
    bad = client.post(f'/projects/{pid}/tree', json={'parent_id': first['id'], 'key':'utm_source','field_label':'X','values':[{'label':'x','value':'x'}]})
    assert bad.status_code == 422


def test_legacy_tree_migration_is_repeatable_and_additive(client):
    db = client.app.state.store
    pid = uuid4().hex[:12]
    historical = {'id': uuid4().hex[:12], 'project_id': pid, 'name': 'Проверенный макет', 'position': 1,
                  'tags': {'unlisted': {'value':'x','label':'Дополнение'}, 'source':{'value':'a','label':'А'}},
                  'field_labels': {'unlisted':'Дополнительно', 'source':'Носитель'}, 'tag_hash': digest({'unlisted':'x','source':'a'})}
    with db.transaction(write=True) as conn:
        conn.execute(store.projects.insert().values(id=pid, name='Старый проект', target_url='https://example.net/',
                     fields=[{'key':'source','label':'Носитель'}], created_at='2025-01-01T00:00:00+00:00', request_id=str(uuid4()),request_hash='0'*64))
        conn.execute(store.codes.insert(), historical)
        conn.execute(store.visits.insert().values(code_id=historical['id'], day=date(2025,1,1), count=7))
    db.initialize()
    path='/projects/'+pid
    p=client.get(path).json()
    assert p['qr_count']==2 and p['codes'][0]['id']==historical['id'] and p['codes'][0]['tags']==historical['tags']
    assert [n['key'] for n in p['tree']] == [None,'source','unlisted']
    prefix, leaf = p['tree'][1:]
    assert prefix['code_id'] is None and leaf['code_id']==historical['id']
    db.initialize()
    assert p==client.get(path).json()
    client.patch(path + '/tree/' + leaf['id'],json={'archived':True})
    updated = client.get(path).json()
    assert updated['tree'][1]['code_id'] and updated['qr_count']==2
    assert client.get(path+'/stats',params={'node_id':prefix['id']}).json()['hourly_missing']==7
    # A legacy release can add a new printed combination during rollback.
    later = {**historical, 'id':uuid4().hex[:12],'position':4,'tags':{'source':{'label':'Б','value':'b'}},'tag_hash':digest({'source':'b'})}
    with db.transaction(write=True) as conn:
        conn.execute(store.codes.insert(), later)
    db.initialize()
    assert any(n['code_id']==later['id'] for n in client.get(path).json()['tree'])


def test_metadata_name_race_and_refresh(client):
    db=client.app.state.store
    p=project(client)
    path='/projects/'+p['id']
    worker=PreviewQueue(db,lambda url: Preview('OG заголовок', b'a JPEG fixture'))
    # Explicitly complete this project's snapshot so the test also composes
    # with a shared external PostgreSQL test DB containing other fixtures.
    def job():
        with db.transaction() as conn:
            version=conn.execute(select(store.previews.c.version).where(store.previews.c.project_id==p['id'])).scalar_one()
        return {'project_id':p['id'],'version':version}
    original=job()
    worker.complete(original,'Заголовок OG', b'first')
    published=client.get(path).json()
    assert published['name']=='Заголовок OG' and client.get(published['preview_url']).content==b'first'
    pending=client.patch(path,json={'target_url':'https://example.net/another'}).json()
    assert pending['preview_url'] is None and pending['name']=='example.net/another'
    worker.complete(original,'Устаревший ответ', b'invalid')
    assert client.get(path).json()['preview_status']=='pending'
    assert client.get(published['preview_url']).status_code==404
    client.patch(path,json={'name':'Моё название'})
    worker.complete(job(),'Автоматический заголовок',b'new')
    result=client.get(path).json()
    assert result['name']=='Моё название' and result['preview_status']=='ready'
    assert client.get(result['preview_url']).content==b'new'


def test_preview_worker_enriches_after_creation(tmp_path):
    from threading import Event
    from time import monotonic, sleep
    from fastapi.testclient import TestClient
    from main import create_app

    started, release = Event(), Event()
    def loader(url):
        started.set()
        assert release.wait(5)
        return Preview('Городские проекты', b'jpeg-from-tested-loader')
    with TestClient(create_app('sqlite:///' + str(tmp_path / 'worker.db'), metadata_loader=loader)) as browser:
        saved = project(browser)
        assert saved['qr_count'] == 1 and saved['preview_status'] == 'pending'
        assert started.wait(5)
        release.set()
        deadline = monotonic() + 5
        while monotonic() < deadline:
            updated = browser.get('/projects/' + saved['id']).json()
            if updated['preview_status'] == 'ready':
                break
            sleep(0.02)
        assert updated['name'] == 'Городские проекты'
        assert browser.get(updated['preview_url']).content == b'jpeg-from-tested-loader'
        assert browser.get('/projects').json()[0]['preview_url'] == updated['preview_url']
