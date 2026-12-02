"""One bounded metadata worker per process and a durable, leased database queue."""

import logging
import time
from threading import Event, Thread

from sqlalchemy import select

from store import previews, projects

log = logging.getLogger('uvicorn.error')


class PreviewQueue:
    def __init__(self, db, loader):
        self.db = db
        self.loader = loader
        self.wake = Event()
        self.stopping = Event()
        self.thread = Thread(target=self._run, daemon=True, name='qr-link-previews')

    def claim(self):
        now = int(time.time())
        with self.db.transaction(write=True) as conn:
            query = (select(previews.c.project_id, previews.c.version, projects.c.target_url)
                     .join(projects).where(previews.c.state == 'pending', previews.c.lease_until <= now)
                     .order_by(projects.c.created_at).limit(1).with_for_update(of=previews, skip_locked=True))
            job = conn.execute(query).mappings().one_or_none()
            if job:
                conn.execute(previews.update().where(previews.c.project_id == job['project_id']).values(lease_until=now + 45))
            return job

    def complete(self, job, title=None, image=None):
        with self.db.transaction(write=True) as conn:
            # Keep the same lock order as interactive project edits. A late
            # HTTP response for the old destination must never replace a new one.
            self.db.project(conn, job['project_id'], lock=True)
            query = select(previews.c.manual_name).where(previews.c.project_id == job['project_id'],
                     previews.c.version == job['version'], previews.c.state == 'pending').with_for_update()
            manual = conn.execute(query).scalar_one_or_none()
            if manual is None:
                return
            if title and not manual:
                conn.execute(projects.update().where(projects.c.id == job['project_id']).values(name=title[:180]))
            conn.execute(previews.update().where(previews.c.project_id == job['project_id']).values(
                image=image, state='ready', lease_until=0))

    def process(self):
        job = self.claim()
        if job is None:
            return False
        try:
            preview = self.loader(job['target_url'])
        except Exception:
            log.exception('Could not fetch link preview for project %s', job['project_id'])
            self.complete(job)
        else:
            self.complete(job, preview.title, preview.image)
        return True

    def _run(self):
        while not self.stopping.is_set():
            self.wake.clear()
            try:
                if self.process():
                    continue
            except Exception:
                log.exception('Could not process link preview queue')
            self.wake.wait(timeout=4)

    def stop(self):
        self.stopping.set()
        self.wake.set()
        # fetch_metadata's hard timeout is 9 seconds.
        self.thread.join(timeout=12)
