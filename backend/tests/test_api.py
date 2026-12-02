import os
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from io import BytesIO
from uuid import uuid4
from zipfile import ZipFile

import pytest
import xlrd
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

import store
from main import create_app


@pytest.fixture
def client(tmp_path):
    database_url = os.getenv('QR_TEST_DATABASE_URL') or 'sqlite:///' + str(tmp_path / 'test.db')
    with TestClient(create_app(database_url, metadata_loader=None), follow_redirects=False) as client:
        yield client


def payload():
    return {'request_id': str(uuid4()), 'name': 'Московские аэропорты',
            'target_url': 'https://example.org/landing?key=a%20b&utm_source=old&key=two#screen',
            'fields': [{'key': 'utm_source', 'label': 'Локация',
                        'options': [{'label': 'Шереметьево', 'value': 'svo'}]}],
            'codes': [{'name': 'Терминал С', 'tags': {'utm_source': {'label': 'Шереметьево', 'value': 'svo'}}},
                      {'name': '=Стикер', 'tags': {}}]}


def create(client, data=None):
    response = client.post('/projects', json=data or payload())
    assert response.status_code == 201, response.text
    return response.json()


def test_immutable_code_and_real_redirect(client, monkeypatch):
    item = create(client)
    code = item['codes'][0]
    path = '/projects/' + item['id']
    redirect = f"/r/{item['id']}/{code['id']}"
    assert client.get(path).json()['fields'][0]['options'][0]['value'] == 'svo'
    assert client.head(redirect).status_code == 302
    assert client.get(path + '/stats').json()['total'] == 0
    monkeypatch.setattr(store, 'now_in_moscow', lambda: datetime(2026, 12, 1, 15, tzinfo=store.MOSCOW))
    first = client.get(redirect)
    assert first.status_code == 302
    assert 'no-store' in first.headers['Cache-Control']
    assert first.headers['location'] == 'https://example.org/landing?key=a%20b&key=two&utm_source=svo#screen'
    svg_path = f"{path}/codes/{code['id']}.svg"
    first_svg = client.get(svg_path).content
    assert b'<svg' in first_svg
    patch = client.patch(path, json={'target_url': 'https://other.ru/новый?x=3#page', 'fields': []})
    assert patch.status_code == 200 and patch.json()['codes'][0]['qr_url'] == code['qr_url']
    assert client.get(svg_path).content == first_svg
    assert client.get(redirect).headers['location'] == patch.json()['codes'][0]['target_url']
    stats = client.get(path + '/stats?date_from=2026-12-01&date_to=2026-12-01').json()
    assert stats['total'] == 2 and stats['days'] == [{'date': '2026-12-01', 'count': 2}]
    assert stats['fields'][0]['values'] == [{'label': 'Шереметьево', 'value': 'svo', 'count': 2}]
    assert client.get(path + '/stats?date_to=2026-11-30').json()['total'] == 0
    assert client.get(f"/r/bogus/{code['id']}").status_code == 404


def test_stats_write_failure_still_redirects(client, monkeypatch):
    item = create(client)
    def failure(*args):
        raise OperationalError('update failed', {}, None)
    monkeypatch.setattr(client.app.state.store, 'count', failure)
    assert client.get(f"/r/{item['id']}/{item['codes'][0]['id']}").status_code == 302


def test_concurrent_retries_and_atomic_updates(client):
    data = payload()
    with ThreadPoolExecutor(5) as pool:
        projects = list(pool.map(lambda _: create(client, data), range(8)))
    assert len({p['id'] for p in projects}) == 1
    item = projects[0]
    path = '/projects/' + item['id']
    assert client.post('/projects', json={**data, 'name': 'Другая кампания'}).status_code == 409
    extra = {'name': 'Две метки', 'tags': {'creative': {'label': 'Вариант «А»', 'value': 'A&1'}}}
    response = client.post(path + '/codes', json={'codes': [extra], 'fields': []})
    assert response.status_code == 422 and client.get(path).json()['fields'] == item['fields']
    addition = {'fields': [{'key': 'creative', 'label': 'Креатив'}], 'codes': [extra, extra]}
    with ThreadPoolExecutor(5) as pool:
        results = list(pool.map(lambda _: client.post(path + '/codes', json=addition), range(5)))
    assert all(r.status_code == 200 and r.json()['qr_count'] == 3 for r in results)
    code = item['codes'][0]['id']
    with ThreadPoolExecutor(8) as pool:
        scans = list(pool.map(lambda _: client.get(f"/r/{item['id']}/{code}"), range(30)))
    assert all(r.status_code == 302 for r in scans)
    assert client.get(path + '/stats').json()['total'] == 30


def test_archive_contains_selected_real_biff_hyperlinks_and_svg(client):
    item = create(client)
    path = '/projects/' + item['id']
    code = item['codes'][0]
    archive_path = path + '/archive.zip'
    full = ZipFile(BytesIO(client.get(archive_path).content))
    assert len(full.namelist()) == 5
    for res in [client.get(archive_path, params={'ids': code['id']}), client.post(archive_path, json={'ids': [code['id']]})]:
        assert res.status_code == 200 and res.headers['Content-Type'] == 'application/zip'
        with ZipFile(BytesIO(res.content)) as bundle:
            assert set(bundle.namelist()) == {'QR SVG/' + code['filename'], 'QR PNG/' + code['filename'][:-4] + '.png', 'QR-коды.xls'}
            assert bundle.read('QR SVG/' + code['filename']) == client.get(path + '/codes/' + code['id'] + '.svg').content
            book = xlrd.open_workbook(file_contents=bundle.read('QR-коды.xls'), formatting_info=True)
            assert book.biff_version == 80
            sheet = book.sheet_by_index(0)
            assert sheet.row_values(1) == [code['name'], code['filename'], code['qr_url'], code['target_url'], 'Шереметьево', 'svo']
            assert sheet.hyperlink_map[1, 1].url_or_path.replace('\\', '/') in bundle.namelist()
            assert sheet.hyperlink_map[1, 2].url_or_path == code['qr_url']
            assert sheet.hyperlink_map[1, 3].url_or_path == code['target_url']
    assert client.get(path + '/stats').json()['total'] == 0
    assert client.get(archive_path + '?ids=missing').status_code == 404


@pytest.mark.parametrize('bad_url', ['javascript:alert(1)', 'https:///bad', 'https://foo\\@other/', 'https://a.com/\nX'])
def test_reject_invalid_target(client, bad_url):
    data = payload()
    assert client.post('/projects', json={**data, 'target_url': bad_url}).status_code == 422


def test_oversize_final_url_rolls_back_whole_batch_and_target(client):
    item = create(client)
    path = '/projects/' + item['id']
    fields = [{'key': f'dim{i}', 'label': f'Поле {i}'} for i in range(8)]
    giant = {f['key']: {'label': 'Вариант', 'value': 'я' * 128} for f in fields}
    bad = client.post(path + '/codes', json={'fields': fields, 'codes': [
        {'name': 'Маленький', 'tags': {'dim0': {'label': 'А', 'value': 'a'}}}, {'name': 'Большой', 'tags': giant}]})
    assert bad.status_code == 422 and client.get(path).json() == item
    bad_target = 'https://example.net/?s=' + 'x' * 3974
    assert client.patch(path, json={'target_url': bad_target}).status_code == 422
    assert client.get(path).json() == item


def test_long_url_stays_clickable_without_excel_formulas(client):
    data = payload()
    data['target_url'] = 'https://example.org/' + 'a' * 3500
    item = create(client, data)
    code = item['codes'][0]
    result = client.get('/projects/' + item['id'] + '/archive.zip', params={'ids': code['id']})
    with ZipFile(BytesIO(result.content)) as bundle:
        sheet = xlrd.open_workbook(file_contents=bundle.read('QR-коды.xls')).sheet_by_index(0)
        assert sheet.hyperlink_map[1, 3].url_or_path == sheet.cell_value(1, 3) == code['target_url']
