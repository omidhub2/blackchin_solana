#!/usr/bin/env python3
"""Resume the verified 917ffc7 deployment; never provision a new identity."""
import argparse
from pathlib import Path
import runpy
import subprocess


def main(activate=False):
    args = argparse.Namespace(
        commit='917ffc71e42965bda6104f989b46a636f8557b05',
        runtime_sha='7e365f6b52167be4dcbdc92a36b088e8b3a86f6ff215e5fea4fd6bff12b25af3',
        ui_sha='0ea4f50883eee448f42e1deb6289ebae4d4c2e02c6a93468d2aaaa0e4567398e',
        activate=activate, resume_only=True)
    runpy.run_path(str(Path(__file__).with_name('deploy-polygon-mainnet.py')))['main'](args)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--activate', action='store_true')
    try:
        main(parser.parse_args().activate)
    except subprocess.CalledProcessError:
        raise SystemExit('Polygon resume stopped by a validation/service check. Existing keys and evidence preserved; no private process output printed.') from None
    except Exception as error:
        raise SystemExit('Polygon resume stopped: ' + str(error)) from None
