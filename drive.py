"""gstudio's data in Google Drive, with rclone: a `gstudio` folder inside the Drive folder MiniMax H3 Vision uses.

The pod already has the folder's link (GDRIVE_FOLDER) and the Google sign-in (GDRIVE_TOKEN, from
`rclone authorize "drive"`) for Vision. gstudio reads the same two variables and sets rclone up from them on each run,
with no config file.

What goes up: library.json (the prompt choices), subjects.json and the subjects' pictures. refs.json (which Vision
reference each picture is on this pod) stays here.

The rules, so nothing on Drive is lost by mistake:
- When ComfyUI starts, the Drive copy is fetched first (newer file wins). Nothing is sent up until that has worked.
- After a change, the files go up a few seconds later (one upload for a burst of edits).
- A picture removed here is moved to `gstudio_trash` on Drive, not deleted.
"""

import asyncio
import json
import logging
import os
import re
import shutil
import time

LOG = logging.getLogger("gstudio")
FOLDER = "gstudio"
TRASH = "gstudio_trash"
LOCAL_ONLY = ("refs.json",)
DELAY = 3.0
TIMEOUT = 600


def folder_id(link):
    """The folder's id from its link (…/folders/<id>, ?id=<id>), or the id itself."""
    link = (link or "").strip()
    m = re.search(r"/folders/([\w-]{10,})", link) or re.search(r"[?&]id=([\w-]{10,})", link)
    if m:
        return m.group(1)
    return link if re.fullmatch(r"[\w-]{10,}", link) else None


def token():
    """The token rclone printed: its JSON, even when the lines around it were pasted too."""
    raw = os.environ.get("GDRIVE_TOKEN", "").strip()
    m = re.search(r"\{.*\}", raw, re.S)
    if not m:
        return None
    try:
        data = json.loads(m.group(0))
    except ValueError:
        return None
    return json.dumps(data) if data.get("refresh_token") or data.get("access_token") else None


def problem():
    """Why Drive can't be used, or None. Neither variable set: Drive is simply off ("off")."""
    if not os.environ.get("GDRIVE_FOLDER") and not os.environ.get("GDRIVE_TOKEN"):
        return "off"
    if not shutil.which("rclone"):
        return "rclone isn't installed on the pod."
    if not folder_id(os.environ.get("GDRIVE_FOLDER")):
        return "GDRIVE_FOLDER isn't a Google Drive folder link."
    if not token():
        return "GDRIVE_TOKEN isn't the token rclone authorize \"drive\" prints (the part in { })."
    return None


def env():
    return {**os.environ, "RCLONE_CONFIG_GD_TYPE": "drive", "RCLONE_CONFIG_GD_SCOPE": "drive",
            "RCLONE_CONFIG_GD_TOKEN": token() or "",
            "RCLONE_CONFIG_GD_ROOT_FOLDER_ID": folder_id(os.environ.get("GDRIVE_FOLDER")) or "",
            "RCLONE_CONFIG": os.devnull}


def why(text):
    if "invalid_grant" in text or "token expired" in text.lower() or "unauthorized" in text.lower():
        return "Google turned the sign-in down: make a new GDRIVE_TOKEN with rclone authorize \"drive\"."
    if "storageQuotaExceeded" in text or "quota" in text.lower():
        return "Google Drive is full."
    lines = [l for l in text.strip().splitlines() if l.strip()]
    return (lines[-1] if lines else "rclone failed")[:300]


async def rclone(*args):
    """Run rclone with Drive set up. Returns (ok, stderr text)."""
    proc = await asyncio.create_subprocess_exec(
        shutil.which("rclone"), *args, "--retries", "3", "--low-level-retries", "10",
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE, env=env())
    try:
        _, err = await asyncio.wait_for(proc.communicate(), TIMEOUT)
    except asyncio.TimeoutError:
        proc.kill()
        return False, "rclone took longer than %d seconds." % TIMEOUT
    return proc.returncode == 0, err.decode("utf-8", "replace")


class Sync:
    """Keeps the local data folder and Drive's gstudio folder the same."""

    def __init__(self):
        self.local = None
        self.before_push = None      # called before each upload (to drop pictures no subject uses)
        self.pulled = False          # the Drive copy has been fetched: uploads may start
        self.state = "idle"          # idle, pulling, pushing, waiting (a change not sent yet), error
        self.error = None
        self.last = None             # when Drive last matched this pod
        self._pull = None
        self._push = None
        self._dirty = False

    def view(self):
        why = problem()
        return {"on": why != "off", "problem": None if why == "off" else why, "state": self.state,
                "error": self.error, "last": self.last, "pulled": self.pulled, "folder": FOLDER}

    def usable(self):
        return problem() is None

    async def ready(self, wait=60):
        """Fetch Drive's copy once (on first use after ComfyUI starts); wait up to `wait` seconds for it."""
        if not self.usable() or self.pulled:
            return
        if self._pull is None or (self._pull.done() and not self.pulled and self.state != "error"):
            self._pull = asyncio.ensure_future(self.pull())
        try:
            await asyncio.wait_for(asyncio.shield(self._pull), wait)
        except asyncio.TimeoutError:
            pass

    async def pull(self):
        self.state, self.error = "pulling", None
        ok, err = await rclone("copy", "gd:" + FOLDER, self.local, "--update",
                               *sum((["--exclude", n] for n in LOCAL_ONLY), []))
        if not ok and ("directory not found" in err or "not found" in err.lower()):
            ok = True                 # nothing on Drive yet: the first upload makes the folder
        if ok:
            self.pulled, self.state, self.last = True, "idle", time.time()
            LOG.info("gstudio: fetched its data from Google Drive")
            if self._dirty:
                self.changed()
        else:
            self.state, self.error = "error", why(err)
            LOG.warning("gstudio couldn't fetch from Google Drive: %s", self.error)

    def changed(self):
        """Something changed here: send it up in a few seconds."""
        if not self.usable():
            return
        self._dirty = True
        if not self.pulled:
            return                    # sent once the Drive copy is in
        if self.state != "pushing":
            self.state = "waiting"
        if self._push is None or self._push.done():
            self._push = asyncio.ensure_future(self._push_soon())

    async def _push_soon(self):
        while self._dirty:
            await asyncio.sleep(DELAY)
            self._dirty = False
            self.state, self.error = "pushing", None
            if self.before_push:
                try:
                    self.before_push()
                except Exception:
                    LOG.exception("gstudio: tidying before the upload failed")
            excludes = sum((["--exclude", n] for n in LOCAL_ONLY), [])
            stamp = time.strftime("-%Y%m%d-%H%M%S")
            ok, err = await rclone("copy", self.local, "gd:" + FOLDER, "--update", *excludes,
                                   "--exclude", "subjects/**")
            if ok and os.path.isdir(os.path.join(self.local, "subjects")):
                # Pictures: a mirror, with what's gone moved to the trash folder instead of deleted.
                ok, err = await rclone("sync", os.path.join(self.local, "subjects"), "gd:%s/subjects" % FOLDER,
                                       "--backup-dir", "gd:%s/subjects" % TRASH, "--suffix", stamp, "--suffix-keep-extension")
            if ok:
                self.last = time.time()
                self.state = "waiting" if self._dirty else "idle"
            else:
                self.state, self.error = "error", why(err)
                LOG.warning("gstudio couldn't save to Google Drive: %s", self.error)
                return

    async def now(self):
        """Sync now: fetch (if that hasn't worked yet), then send everything up."""
        if not self.usable():
            return
        if not self.pulled:
            self._pull = asyncio.ensure_future(self.pull())
            await self._pull
            if not self.pulled:
                return
        self._dirty = True
        if self._push is None or self._push.done():
            self._push = asyncio.ensure_future(self._push_soon())
        await self._push


SYNC = Sync()
