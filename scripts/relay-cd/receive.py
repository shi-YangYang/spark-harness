"""Installed separately as the forced SSH command; never run a received host script."""

import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import re
from select import select as wait_for_input
import signal
import stat
import subprocess
import sys
import tempfile
from time import monotonic
from urllib.parse import urlsplit
import zipfile

CD = Path(__file__).resolve().parent
ROOT = CD.parent
OVERRIDE = ROOT / "compose.override.yaml"
BASE = "node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8"
MAX_BYTES = 16 * 1024 * 1024
IDLE_SECONDS = 120
UPLOAD_SECONDS = 480
PAGES = {
    "/myadmin": "index.html", "/myadmin/admin.js": "admin.js",
    "/myadmin/admin.css": "admin.css", "/myadmin/spark.svg": "spark.svg",
    "/download/": "download.html", "/download/download.js": "download.js",
    "/download/download.css": "download.css", "/download/spark.svg": "spark.svg",
}
REQUIRED = {
    "LICENSE", "package.json", "package-lock.json", "src/main.ts", "src/relay/index.ts",
    "src/relay/admin.ts", "src/relay/accounts.ts", "src/shared/team.ts",
    "node_modules/zod/package.json", "node_modules/zod/index.js",
} | {"dist/admin/" + name for name in PAGES.values()}


class Failure(Exception):
    """Only fixed operator-facing diagnostics may be returned to Actions."""


def require(condition, message):
    if not condition:
        raise Failure(message)


def receive_archive(fd):
    # A slow upload can still make progress. Bound both silence and the time holding the lock.
    blob = bytearray()
    last = monotonic()
    deadline = last + UPLOAD_SECONDS
    while True:
        idle = last + IDLE_SECONDS
        timeout = max(0, min(idle, deadline) - monotonic())
        ready, _, _ = wait_for_input([fd], [], [], timeout)
        now = monotonic()
        require(now < deadline, "Upload timed out: 8 minute transfer limit reached")
        require(ready and now < idle, "Upload stalled: no data for 120 seconds")
        chunk = os.read(fd, min(65536, MAX_BYTES + 1 - len(blob)))
        if not chunk:
            return blob
        last = now
        blob.extend(chunk)
        require(len(blob) <= MAX_BYTES, "Application archive too large")


def report(message):
    try:
        os.write(1, (message + "\n").encode("ascii"))
    except OSError:
        # A closed SSH channel must not interrupt cutover or rollback.
        pass


def decode(blob, revision):
    require(len(blob) <= MAX_BYTES, "Application archive too large")
    files = {}
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        require(z.comment == f"spark-relay-v1 {revision} {BASE}".encode(), "Wrong revision or runtime")
        entries = z.infolist()
        require(len(entries) <= 4096 and sum(i.file_size for i in entries) <= 64 * 1024 * 1024,
                "Expanded package too large")
        for item in entries:
            name = item.orig_filename
            allowed = name in REQUIRED or name == "node_modules/.package-lock.json" or re.fullmatch(
                r"src/(?:relay|shared)/[\w-]+\.ts|node_modules/zod/(?:[\w-][\w.-]*/)*[\w-][\w.-]*", name)
            require(allowed and name not in files and stat.S_ISREG(item.external_attr >> 16)
                    and item.compress_type == zipfile.ZIP_DEFLATED, "Invalid application file")
            files[name] = z.read(item)
    require(all(files.get(name) for name in REQUIRED), "Incomplete relay or pages")
    package = json.loads(files["package.json"])
    require(package["name"] == "spark-harness-relay" and set(package["dependencies"]) == {"zod"},
            "Unexpected application")
    return files


def run(*args, timeout=20):
    result = subprocess.run(args, cwd=ROOT, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout)
    require(result.returncode == 0, "Service command or HTTPS request failed")
    return result.stdout


def docker(*args, timeout=20):
    return run("docker", *args, timeout=timeout).decode().strip()


def check_host(config):
    require(platform.python_version() == config["python"]
            and docker("version", "--format", "{{.Server.Version}}") == config["docker"]
            and docker("compose", "version", "--short") == config["compose"], "Host tool version changed")
    require(hashlib.sha256((ROOT / "compose.yaml").read_bytes()).hexdigest() == config["compose_sha256"]
            and docker("compose", "config", "--services") == "relay"
            and docker("compose", "config", "--images") == config["image"], "Unexpected Compose project")
    image = docker("image", "inspect", "--format", "{{.Id}} {{.Os}}/{{.Architecture}}", config["image"])
    require(image == config["image_id"] + " linux/amd64", "Wrong base image")


def check_container(config, release):
    cid = docker("compose", "ps", "-q", "relay")
    require(re.fullmatch("[0-9a-f]{12,64}", cid), "Expected one running relay")
    template = ("{{.Image}} {{.State.Health.Status}} {{.Config.User}} {{.Config.WorkingDir}}\n"
                "{{json .Mounts}}\n{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}")
    status, mounts, networks = docker("inspect", "--format", template, cid).splitlines()
    require(status == config["image_id"] + " healthy node /app"
            and docker("exec", cid, "node", "-v") == "v24.24.0", "Unexpected relay runtime or health")
    mounted = {item["Destination"]: item for item in json.loads(mounts)}
    data = mounted.pop("/data")
    require(data["Type"] == "volume" and data["Name"] == config["volume"] and data["RW"],
            "Data volume changed")
    if release:
        app = mounted.pop("/app")
        # Docker Desktop may prefix the host's source path.
        require(app["Type"] == "bind" and not app["RW"] and app["Source"].endswith("/.spark-cd/releases/" + release),
                "Application mount mismatch")
    require(not mounted, "Unexpected mount")
    return networks, cid


def check_web(origin, release, cid):
    url = urlsplit(origin)
    require(url.scheme == "https" and url.hostname and not (url.username or url.password or url.path
            or url.query or url.fragment), "Expected the relay HTTPS origin")
    port = url.port or 443
    route = f"{url.hostname}:{port}:127.0.0.1:{port}"

    def get(path, status=200):
        response = run("curl", "-q", "-sS", "--noproxy", "*", "--connect-to", route,
                       "--max-time", "7", "--max-filesize", "4194304", "-D", "-", origin + path)
        headers, sep, body = response.partition(b"\r\n\r\n")
        require(sep and headers.split()[1] == str(status).encode(), "Unexpected HTTP status: " + path)
        if status == 308:
            require(b"location: /download/" in headers.lower().splitlines(), "Unexpected root redirect")
        return body

    require(json.loads(get("/healthz")) == {"ok": True}, "Relay is not healthy")
    get("/", 308)
    get("/v1/admin/bundle", 401)
    catalog = json.loads(get("/v1/downloads"))
    require(isinstance(catalog.get("installers"), list), "Invalid download catalog")
    names = sorted(set(PAGES.values()))
    if release:
        folder = CD / "releases" / release / "dist/admin"
        expected = {name: hashlib.sha256((folder / name).read_bytes()).hexdigest() for name in names}
    else:
        # During bootstrap and a first rollback the original assets live only inside the image.
        sums = docker("exec", cid, "sha256sum", *["dist/admin/" + name for name in names])
        expected = {Path(path).name: digest for digest, path in (line.split() for line in sums.splitlines())}
    assets = {}
    for path, name in PAGES.items():
        body = get(path)
        assets[path] = hashlib.sha256(body).hexdigest()
        require(body and assets[path] == expected[name], "Page content mismatch: " + path)
    return catalog, assets


def overlay(release):
    mount = {"type": "bind", "source": "./.spark-cd/releases/" + release, "target": "/app",
             "read_only": True, "bind": {"create_host_path": False}}
    return json.dumps({"x-spark-relay": release, "services": {"relay": {"volumes": [mount]}}}).encode()


def active_release():
    for name in ("compose.override.yml", "docker-compose.override.yaml", "docker-compose.override.yml"):
        require(not os.path.lexists(ROOT / name), "Conflicting Compose override")
    if not os.path.lexists(OVERRIDE):
        return None
    require(not OVERRIDE.is_symlink() and OVERRIDE.is_file(), "Invalid override")
    saved = OVERRIDE.read_bytes()
    name = json.loads(saved).get("x-spark-relay", "")
    require(re.fullmatch("[a-f0-9]{40}-[a-f0-9]{64}", name) and saved == overlay(name),
            "Refusing to replace an unmanaged override")
    return name


def stage(release, files):
    versions = CD / "releases"
    versions.mkdir(mode=0o700, exist_ok=True)
    target = versions / release
    if target.exists():
        # A retry may reuse a complete, immutable release; never merge two versions.
        paths = {p.relative_to(target).as_posix() for p in target.rglob("*") if p.is_file()}
        require(not target.is_symlink() and paths == files.keys()
                and all((target / name).read_bytes() == data for name, data in files.items()),
                "Inconsistent saved application")
        return
    with tempfile.TemporaryDirectory(dir=versions) as tmp:
        app = Path(tmp) / "app"
        for name, data in files.items():
            file = app / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(data)
        app.rename(target)


def select(release):
    if release is None:
        OVERRIDE.unlink(missing_ok=True)
    else:
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            path = Path(tmp) / "next"
            path.write_bytes(overlay(release))
            path.replace(OVERRIDE)
    docker("compose", "up", "--detach", "--no-build", "--pull", "never", "--no-deps",
           "--wait", "--wait-timeout", "60", "relay", timeout=90)


def deploy(config, release, files):
    previous = active_release()
    check_host(config)
    networks, cid = check_container(config, previous)
    before = check_web(config["origin"], previous, cid)
    if release is None:
        return "Relay preflight passed"
    stage(release, files)
    require(active_release() == previous, "Concurrent change to relay configuration")
    if previous == release:
        return "Already deployed: " + release
    try:
        select(release)
        active, cid = check_container(config, release)
        require(active == networks, "Relay network changed")
        catalog, _ = check_web(config["origin"], release, cid)
        require(catalog == before[0], "Download catalog changed")
    except BaseException as problem:
        try:
            select(previous)
            active, cid = check_container(config, previous)
            require(active == networks and check_web(config["origin"], previous, cid) == before,
                    "Previous version verification failed")
        except BaseException:
            raise Failure("Deployment and rollback failed; check the relay immediately") from None
        reason = str(problem) if isinstance(problem, Failure) else "Service verification failed"
        raise Failure(reason + "; previous relay restored") from None
    return "Deployed: " + release


def main():
    command = os.environ.get("SSH_ORIGINAL_COMMAND", "")
    request = re.fullmatch(r"deploy ([0-9a-f]{40}) ([0-9a-f]{64})", command)
    require(command == "check" or request, "Unsupported command")
    os.umask(0o022)
    lock = os.open(CD, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        config = json.loads((CD / "config.json").read_bytes())
        if not request:
            return deploy(config, None, None)
        revision, digest = request.groups()
        report("Receiving relay archive")
        blob = receive_archive(sys.stdin.fileno())
        # Once the entire artifact arrived, complete the cutover or rollback even if SSH disconnects.
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
        require(hashlib.sha256(blob).hexdigest() == digest, "Incomplete or incorrect archive")
        files = decode(blob, revision)
        report("Relay archive verified; starting service preflight")
        return deploy(config, revision + "-" + digest, files)
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        report(main())
    except Failure as error:
        sys.exit("Relay: " + str(error))
    except BlockingIOError:
        sys.exit("Relay: A deployment is already in progress")
    except Exception:
        sys.exit("Relay: Deployment rejected: check host configuration, package and service state")
