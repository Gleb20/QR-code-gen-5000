import logging
import os
from contextlib import asynccontextmanager
from datetime import date
from typing import Literal
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse, Response
from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError

from exports import archive, png, svg
from metadata import fetch_metadata
from preview_queue import PreviewQueue
from tree import Tree
from models import AddCodes, Branch, BranchEdit, Create, ProjectInput, Selection
from store import Store, previews

log = logging.getLogger('uvicorn.error')


def attachment(name, fallback, inline=False):
    disposition = 'inline' if inline else 'attachment'
    return {'Content-Disposition': disposition + '; filename="' + fallback + '"; filename*=UTF-8\'\'' + quote(name, safe=''),
            'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}


def create_app(database_url=None, qr_page_base=None, metadata_loader=fetch_metadata):
    db = Store(database_url or os.getenv('DATABASE_URL', 'sqlite:///./qr.local.sqlite3'),
               qr_page_base or os.getenv('QR_PAGE_BASE', 'https://gleb20.github.io/QR-code-gen-5000/qr/'))

    queue = PreviewQueue(db, metadata_loader) if metadata_loader else None

    @asynccontextmanager
    async def lifespan(app):
        db.initialize()
        if queue:
            queue.thread.start()
        try:
            yield
        finally:
            if queue:
                queue.stop()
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
        project = db.create(data)
        if queue:
            queue.wake.set()
        return project

    @app.get('/projects/{project_id}')
    def get_project(project_id: str):
        with db.transaction() as conn:
            return db.output(conn, db.project(conn, project_id))

    @app.patch('/projects/{project_id}')
    def edit(project_id: str, data: ProjectInput):
        project = db.change(project_id, data.model_dump(exclude_none=True))
        if queue and project['preview_status'] == 'pending':
            queue.wake.set()
        return project

    @app.post('/projects/{project_id}/codes')
    def add(project_id: str, data: AddCodes):
        return db.change(project_id, data.model_dump(include={'fields'}, exclude_none=True), data.codes)

    @app.get('/projects/{project_id}/tree')
    def get_tree(project_id: str):
        with db.transaction() as conn:
            db.project(conn, project_id)
            return db.tree(conn, project_id).output()

    @app.post('/projects/{project_id}/tree')
    def add_branch(project_id: str, data: Branch):
        return db.edit_tree(project_id, data)

    @app.patch('/projects/{project_id}/tree/{node_id}')
    def edit_branch(project_id: str, node_id: str, data: BranchEdit):
        return db.edit_tree(project_id, data, node_id)

    @app.get('/projects/{project_id}/preview.jpg')
    def get_preview(project_id: str, v: str | None = None):
        with db.transaction() as conn:
            query = select(previews.c.image).where(previews.c.project_id == project_id)
            if v:
                query = query.where(previews.c.version == v)
            image = conn.execute(query).scalar_one_or_none()
        if image is None:
            raise HTTPException(404, 'Изображение отсутствует')
        caching = 'public, max-age=86400, immutable' if v else 'no-cache'
        return Response(image, media_type='image/jpeg', headers={'Cache-Control': caching, 'X-Content-Type-Options': 'nosniff'})

    @app.get('/projects/{project_id}/stats')
    def stats(project_id: str, date_from: date | None = None, date_to: date | None = None,
              node_id: str | None = None, scope: Literal['subtree', 'exact'] = 'subtree'):
        with db.transaction() as conn:
            return db.statistics(conn, project_id, date_from, date_to, node_id, exact=scope == 'exact')

    @app.get('/projects/{project_id}/codes/{code_id}.{fmt}')
    def download(project_id: str, code_id: str, fmt: Literal['svg', 'png'], inline: bool = False):
        with db.transaction() as conn:
            code = db.find_code(conn, project_id, code_id)
        image, media = (svg, 'image/svg+xml') if fmt == 'svg' else (png, 'image/png')
        headers = attachment(code['filename'][:-4] + '.' + fmt, code_id + '.' + fmt, inline)
        return Response(image(code['qr_url']), media_type=media, headers=headers)

    def download_selection(project_id, ids, node_id=None):
        project = get_project(project_id)
        tree = Tree(project['tree'])
        selected = project['codes']
        if ids is None:
            eligible = {node['code_id'] for node in tree.eligible()}
            if node_id:
                eligible &= tree.scope(node_id)
            selected = [code for code in selected if code['id'] in eligible]
        if ids is not None and node_id is not None:
            raise HTTPException(422, 'Выберите либо конкретные QR-коды, либо ветку')
        if ids is not None:
            # Keep the archive and register in the same order as the project.
            wanted = set(ids)
            if not wanted or len(wanted) > 2001:
                raise HTTPException(422, 'Выберите QR-коды для скачивания')
            selected = [code for code in selected if code['id'] in wanted]
            if len(selected) != len(wanted):
                raise HTTPException(404, 'Один из выбранных QR-кодов не найден')
        if not selected:
            raise HTTPException(422, 'В проекте ещё нет QR-кодов')
        return Response(archive(project, selected), media_type='application/zip',
                        headers=attachment(project['name'] + '.zip', 'qr-' + project_id + '.zip'))

    @app.get('/projects/{project_id}/archive.zip')
    def get_zip(project_id: str, ids: str | None = None, node_id: str | None = None):
        return download_selection(project_id, ids.split(',') if ids is not None else None, node_id)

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
