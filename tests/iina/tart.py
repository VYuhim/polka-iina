"""Run guest.sh in a private macOS VM. All deadlines are enforced on the host."""
import argparse
import os
import signal
import subprocess
import sys
import time
import uuid
from pathlib import Path

BOOT_SECONDS = 120
TEST_SECONDS = 35 * 60
STOP_SECONDS = 35
GUEST_ROOT = "/Volumes/My Shared Files/src"


def tart(*args, timeout, **options):
    return subprocess.run(["tart", *args], timeout=timeout, **options)


def wait_for_guest(vm, runner):
    deadline = time.monotonic() + BOOT_SECONDS
    while (remaining := deadline - time.monotonic()) > 0:
        if runner.poll() is not None:
            raise RuntimeError(f"VM {vm} завершилась при запуске (код {runner.returncode})")
        try:
            probe = tart("exec", vm, "test", "-r", f"{GUEST_ROOT}/tests/iina/guest.sh",
                         timeout=min(5, remaining), stderr=subprocess.DEVNULL)
            if probe.returncode == 0:
                return
        except subprocess.TimeoutExpired:
            pass
        time.sleep(min(1, max(0, deadline - time.monotonic())))
    raise TimeoutError(f"Guest Agent не ответил за {BOOT_SECONDS} с: {vm}")


def cleanup(vm, runner):
    if runner is not None and runner.poll() is None:
        try:
            tart("stop", vm, timeout=STOP_SECONDS, check=True)
            runner.wait(timeout=5)
        except (subprocess.SubprocessError, OSError) as error:
            print(f"Не удалось штатно остановить {vm}: {error}", file=sys.stderr)
            runner.kill()
            runner.wait(timeout=5)
    # clone may have registered a disk even if the command failed or was interrupted.
    tart("delete", vm, timeout=60, check=True)


def run(image, scenario):
    vm = f"polka-{uuid.uuid4()}"
    print(f"Tart VM: {vm}", flush=True)
    runner = None
    try:
        tart("clone", image, vm, timeout=600, check=True,
             env={**os.environ, "TART_NO_AUTO_PRUNE": "1"})
        runner = subprocess.Popen(["tart", "run", "--no-graphics", f"--dir=src:{Path.cwd()}:ro", vm])
        wait_for_guest(vm, runner)
        tart("exec", vm, "/bin/zsh", "-lc",
             f'cd "{GUEST_ROOT}" && POLKA_TART_GUEST=1 sh tests/iina/guest.sh {scenario}',
             timeout=TEST_SECONDS, check=True)
    finally:
        original_error = sys.exc_info()[1]
        try:
            cleanup(vm, runner)
        except (subprocess.SubprocessError, OSError) as error:
            print(f"Очистка не подтверждена; проверьте клон {vm}: {error}", file=sys.stderr)
            if original_error is None:
                raise


def interrupt(signum, frame):
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("scenario", choices=["resume", "audio-native", "audio-fallback"], nargs="?", default="resume")
    scenario = parser.parse_args().scenario
    image = os.environ.get("POLKA_VM_IMAGE")
    if not image:
        sys.exit("Укажите имя подготовленного образа в POLKA_VM_IMAGE (см. README)")
    signal.signal(signal.SIGTERM, interrupt)
    try:
        run(image, scenario)
    except (subprocess.SubprocessError, OSError, RuntimeError) as error:
        sys.exit(str(error))
