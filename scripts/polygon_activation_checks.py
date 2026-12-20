"""Read-only deployment checks. No database or key mutation belongs here."""
import json
from pathlib import Path
import re


def bridge_probe_code(core_runtime):
    # The standalone EVM artifact deliberately lacks the full core dependency
    # tree. Resolve the bridge from the active systemd core runtime, not /current
    # (rollback base) or the standalone EVM artifact.
    module = (Path(core_runtime) / 'src/infrastructure/security/evm-bridge.js').as_uri()
    return "import{evmBridge}from" + json.dumps(module) + ";try{console.log(JSON.stringify(await evmBridge('polygon-mainnet',{kind:'dashboard',role:'admin',userId:'preflight'},'health',{})));}catch(error){const code=/^[A-Z][A-Z0-9_]{0,80}$/.test(error.code??'')?error.code:'READINESS_PROBE_FAILED';console.log(JSON.stringify({probeError:code}));}"


def validate_cursor(cursor, block, finalized_height):
    """Allow a stopped scanner to continue only on its exact finalized chain."""
    if not isinstance(cursor, dict) or cursor.get('network_id') != 'polygon-mainnet' or cursor.get('status') != 'running':
        raise RuntimeError('Existing Polygon scanner state requires review; cursor preserved.')
    height, finalized = cursor.get('height'), str(finalized_height)
    if not isinstance(height, str) or not re.fullmatch('0|[1-9][0-9]*', height) or not re.fullmatch('0|[1-9][0-9]*', finalized):
        raise RuntimeError('Invalid scanner height; cursor preserved.')
    if int(height) > int(finalized) or not isinstance(block, dict) or block.get('number') != hex(int(height)):
        raise RuntimeError('Scanner cursor is not verified finalized history; cursor preserved.')
    expected, actual = cursor.get('block_hash'), block.get('hash')
    if not isinstance(expected, str) or not re.fullmatch('0x[0-9a-fA-F]{64}', expected) or not isinstance(actual, str) or expected.lower() != actual.lower():
        raise RuntimeError('Scanner canonical hash mismatch; cursor preserved.')


def readiness_status(health, authority=None):
    """Return a bounded diagnostic without request bodies, credentials or URLs."""
    if not isinstance(health, dict):
        return False, {'probeError': 'INVALID_READINESS_RESPONSE'}
    names = ('custody', 'scanner', 'withdrawals', 'webhooks')
    rows = health.get('workers') if isinstance(health.get('workers'), list) else []
    workers = {name: next((row.get('status') for row in rows if isinstance(row, dict) and row.get('name') == name), 'missing') for name in names}
    workers = {name: value if value in ('ok', 'error', 'disabled', 'missing') else 'unknown' for name, value in workers.items()}
    api_ready = health.get('ready') is True and health.get('networkId') == 'polygon-mainnet' and health.get('chainId') == '137' and health.get('policyMode') == 'network-usd' and health.get('executionReady') is True and health.get('withdrawalsEnabled') is True and all(value == 'ok' for value in workers.values())
    authority_ready = isinstance(authority, dict) and authority.get('ready') is True
    error = health.get('probeError')
    if not isinstance(error, str) or not re.fullmatch('[A-Z][A-Z0-9_]{0,80}', error):
        error = None
    return api_ready and authority_ready, {'apiReady': api_ready, 'authorityReady': authority_ready, 'workers': workers, **({'probeError': error} if error else {})}
