"""One-command clean-checkout launcher for Bot Pre-Flight Test."""
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
BACKEND_DIR = os.path.join(ROOT, "preflight-backend", "backend")
FRONTEND_DIR = os.path.join(ROOT, "project-bolt-sb1-5x8hcjvw", "project")
DIST_INDEX = os.path.join(FRONTEND_DIR, "dist", "index.html")


def main() -> int:
    env_path = os.path.join(BACKEND_DIR, ".env")
    example_path = os.path.join(BACKEND_DIR, ".env.example")
    if not os.path.exists(env_path) and os.path.exists(example_path):
        shutil.copyfile(example_path, env_path)

    if not os.path.exists(DIST_INDEX):
        npm = shutil.which("npm")
        if npm:
            subprocess.check_call([npm, "install"], cwd=ROOT)
            subprocess.check_call([npm, "run", "build"], cwd=ROOT)

    env = os.environ.copy()
    if not os.path.exists(env_path):
        env.setdefault("DELTA_MOCK", "1")
        env.setdefault("CORS_ORIGINS", "*")

    print("Starting Bot Pre-Flight Test at http://127.0.0.1:8000 ...")
    return subprocess.call(
        [sys.executable, "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", "8000"],
        cwd=BACKEND_DIR,
        env=env,
    )


if __name__ == "__main__":
    raise SystemExit(main())
