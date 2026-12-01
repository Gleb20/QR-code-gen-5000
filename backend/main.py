import logging
import os
from contextlib import asynccontextmanager
from datetime import date
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse, Response
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from exports import archive, svg
from models import AddCodes, Create, ProjectInput, Selection
from store import Store

log = logging.getLogger('uvicorn.error')


def attachment(name, fallback):
    return {'Content-Disposition': 'attachment; filename="' + fallback + '"; filename*=UTF-8\'\'' + quote(name, safe=''),
            'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}


def create_app(database_url=None, qr_page_base=None):
    db = Store(database_url or os.getenv('DATABASE_URL', 'sqlite:///./qr.local.sqlite3'),
               qr_page_base or os.getenv('QR_PAGE_BASE', 'https://gleb20.github.io/QR-code-gen-5000/qr/'))

    @asynccontextmanager
    async def lifespan(app):
        db.initialize()
        try:
            yield
        finally:
            db.engine.dispose()

    app = FastAPI(title='QR-коды', lifespan=lifespan, docs_url=None, redoc_url=None)
    app.state.store = db
    origins = os.getenv('CORS_ORIGINS', 'https://gleb20.github.io,http://localhost:5173,http://127.0.0.1:5173')
    app.add_middleware(CORSMiddleware, allow_origins=[o.strip() for o in origins.split(',') if o.strip()],
                       allow_methods=['GET', 'HEAD', 'POST', 'PATCH'], allow_headers=['Content-Type'],
                       expose_headers=['Content-Disposition'])

    @app.get('/health')
    def health():
        with db.transaction() as conn:
            conn.execute(text('SELECT 1'))
        return {'status': 'ok'}

    @app.get('/projects')
    def catalog():
        with db.transaction() as conn:
            return db.list_projects(conn)

    @app.post('/projects', status_code=201)
    def create(data: Create):
        return db.create(data)

    @app.get('/projects/{project_id}')
    def get_project(project_id: str):
        with db.transaction() as conn:
            return db.output(conn, db.project(conn, project_id))

    @app.patch('/projects/{project_id}')
    def edit(project_id: str, data: ProjectInput):
        return db.change(project_id, data.model_dump(exclude_none=True))

    @app.post('/projects/{project_id}/codes')
    def add(project_id: str, data: AddCodes):
        return db.change(project_id, data.model_dump(include={'fields'}, exclude_none=True), data.codes)

    @app.get('/projects/{project_id}/stats')
    def stats(project_id: str, date_from: date | None = None, date_to: date | None = None):
        with db.transaction() as conn:
            return db.statistics(conn, project_id, date_from, date_to)

    @app.get('/projects/{project_id}/codes/{code_id}.svg')
    def download(project_id: str, code_id: str):
        with db.transaction() as conn:
            code = db.find_code(conn, project_id, code_id)
        return Response(svg(code['qr_url']), media_type='image/svg+xml', headers=attachment(code['filename'], code_id + '.svg'))

    def download_selection(project_id, ids):
        project = get_project(project_id)
        selected = project['codes']
        if ids is not None:
            # Keep the archive and register in the same order as the project.
            wanted = set(ids)
            if not wanted or len(wanted) > 2000:
                raise HTTPException(422, 'Выберите QR-коды для скачивания')
            selected = [code for code in selected if code['id'] in wanted]
            if len(selected) != len(wanted):
                raise HTTPException(404, 'Один из выбранных QR-кодов не найден')
        if not selected:
            raise HTTPException(422, 'В проекте ещё нет QR-кодов')
        return Response(archive(project, selected), media_type='application/zip',
                        headers=attachment(project['name'] + '.zip', 'qr-' + project_id + '.zip'))

    @app.get('/projects/{project_id}/archive.zip')
    def get_zip(project_id: str, ids: str | None = None):
        return download_selection(project_id, ids.split(',') if ids is not None else None)

    @app.post('/projects/{project_id}/archive.zip')
    def post_zip(project_id: str, selection: Selection):
        return download_selection(project_id, selection.ids)

    @app.api_route('/r/{project_id}/{code_id}', methods=['GET', 'HEAD'])
    def redirect(project_id: str, code_id: str, request: Request):
        with db.transaction() as conn:
            code = db.find_code(conn, project_id, code_id)
        if request.method == 'GET':
            try:
                with db.transaction(write=True) as conn:
                    db.count(conn, code_id)
            except SQLAlchemyError:
                # A temporary statistics failure must never strand a scan.
                log.exception('Could not record QR visit %s/%s', project_id, code_id)
        return RedirectResponse(code['target_url'], status_code=302,
                                headers={'Cache-Control': 'no-store, max-age=0', 'Referrer-Policy': 'no-referrer'})

    return app


app = create_app()
