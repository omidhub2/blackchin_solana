import { ERC20, Transaction, address, amount, fail, network, transferCall } from './domain.mjs';
import { keccak256, decodeBytes32String } from 'ethers';
import {createReadRpcPolicy} from './rpc-read-policy.mjs';
import {createBscPaymaster} from './bsc-paymaster.mjs';

function integer(value) { if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value)) throw fail('INVALID_RPC_INTEGER'); return BigInt(value); }
const hex = value => '0x' + BigInt(value).toString(16);
export function createEvmRpc({ networkId, url, tokenLogsUrl, expectedGenesisHash, fetchImpl = fetch, confirmations = 20, maxGasLimit = 500000n, timeoutMs = 10000, minRequestIntervalMs = 0, readRetryLimit=0, scannerLogRangeEnabled=false, bscFeeSponsorship }) {
  const config = network(networkId), endpoint = new URL(url);
  if (bscFeeSponsorship && networkId !== 'bsc-mainnet') throw Error('MegaFuel requires BSC Mainnet');
  const paymaster = bscFeeSponsorship && createBscPaymaster(bscFeeSponsorship, fetchImpl);
  const logsEndpoint = tokenLogsUrl ? new URL(tokenLogsUrl) : null;
  if (logsEndpoint && (logsEndpoint.protocol !== 'https:' || logsEndpoint.username || logsEndpoint.password || logsEndpoint.hash)) throw Error('Verified HTTPS token log RPC required');
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash || !/^0x[0-9a-f]{64}$/i.test(expectedGenesisHash) ||
      !Number.isSafeInteger(confirmations) || confirmations < 1) throw Error('Verified HTTPS EVM RPC configuration required');
  if (!Number.isSafeInteger(minRequestIntervalMs) || minRequestIntervalMs < 0 || minRequestIntervalMs > 5000) throw Error('Invalid RPC request interval');
  let sequence = 0;
  const readPolicy=createReadRpcPolicy({intervalMs:minRequestIntervalMs,retries:readRetryLimit});
  async function request(target, method, params = []) {
    return readPolicy(method,async()=>{
    const requestId = ++sequence;
    let response, body;
    try { response = await fetchImpl(target, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }) }); }
    catch { throw fail('EVM_RPC_UNAVAILABLE', 'Network RPC is unavailable', 503); }
    if(response.status===429){const retry=response.headers?.get?.('retry-after');const delay=retry&&/^\d+(?:\.\d+)?$/.test(retry)?Number(retry)*1000:retry?Date.parse(retry)-Date.now():undefined;try{await response.body?.cancel?.();}catch{}throw Object.assign(fail('EVM_RPC_RATE_LIMITED','RPC provider rate limit',503),{retryAfterMs:delay});}
    try{body=await response.json();}catch{throw fail('EVM_RPC_UNAVAILABLE','Network RPC is unavailable',503);}
    if (!response.ok || !body || body.id !== requestId || body.jsonrpc !== '2.0' || body.error || !Object.hasOwn(body, 'result')) throw fail('EVM_RPC_REJECTED', 'The network could not complete this operation', 503);
    return body.result;
    });
  }
  async function scanTransferLogsRange({first,last,contracts,toTopics}){
    const start=integer(first?.number),end=integer(last?.number);
    if(end<start||end-start>=25n||!/^0x[0-9a-f]{64}$/i.test(first?.hash??'')||!/^0x[0-9a-f]{64}$/i.test(last?.hash??'')||!Array.isArray(contracts)||!contracts.length||contracts.some(value=>address(value)!==value)||!Array.isArray(toTopics)||!toTopics.length||toTopics.length>100||toTopics.some(value=>!/^0x[0-9a-f]{64}$/.test(value)))throw fail('INVALID_TOKEN_LOG_WINDOW');
    const target=logsEndpoint??endpoint;
    const [chain,left,right]=await Promise.all([request(target,'eth_chainId'),request(target,'eth_getBlockByNumber',[first.number,false]),request(target,'eth_getBlockByNumber',[last.number,false])]);
    if(integer(chain).toString()!==config.chainId||integer(left?.number)!==start||integer(right?.number)!==end||left?.hash?.toLowerCase()!==first.hash.toLowerCase()||right?.hash?.toLowerCase()!==last.hash.toLowerCase())throw fail('TOKEN_LOG_NETWORK_MISMATCH');
    const logs=[];
    for(let offset=0;offset<contracts.length;offset+=5){const rows=await request(target,'eth_getLogs',[{fromBlock:first.number,toBlock:last.number,address:contracts.slice(offset,offset+5),topics:[ERC20.getEvent('Transfer').topicHash,null,toTopics]}]);if(!Array.isArray(rows))throw fail('INVALID_TRANSFER_LOGS');logs.push(...rows);}
    return logs;
  }
  async function call(method, params = []) {
    if (method !== 'eth_getLogs' || !logsEndpoint) return request(endpoint, method, params);
    const filter = params[0], tag = filter?.fromBlock;
    if (!/^0x[0-9a-f]+$/i.test(tag ?? '') || filter.toBlock !== tag || filter.blockHash) throw fail('EXACT_TOKEN_LOG_BLOCK_REQUIRED');
    // The primary provider retains the pinned genesis check. A log-only provider
    // must agree on chain ID AND the exact canonical block before supplying logs.
    const [chain, primary, secondary] = await Promise.all([
      request(logsEndpoint, 'eth_chainId'),
      request(endpoint, 'eth_getBlockByNumber', [tag, false]),
      request(logsEndpoint, 'eth_getBlockByNumber', [tag, false])
    ]);
    if (integer(chain).toString() !== config.chainId || !/^0x[0-9a-f]{64}$/i.test(primary?.hash ?? '') ||
        primary.hash.toLowerCase() !== secondary?.hash?.toLowerCase() || integer(primary.number) !== BigInt(tag) || integer(secondary.number) !== BigInt(tag)) throw fail('TOKEN_LOG_NETWORK_MISMATCH');
    // Public log providers cap the number of contracts per filter. Anchor once,
    // then query disjoint chunks in parallel without changing the block range.
    if(Array.isArray(filter.address)&&filter.address.length>5){
      const chunks=[];
      for(let index=0;index<filter.address.length;index+=5)chunks.push(request(logsEndpoint,method,[{...filter,address:filter.address.slice(index,index+5)}]));
      const results=await Promise.all(chunks);
      if(results.some(rows=>!Array.isArray(rows)))throw fail('INVALID_TRANSFER_LOGS');
      return results.flat();
    }
    return request(logsEndpoint, method, params);
  }
  async function verifyNetworkIdentity() {
    const [chain, genesis] = await Promise.all([call('eth_chainId'), call('eth_getBlockByNumber', ['0x0', false])]);
    if (integer(chain).toString() !== config.chainId || genesis?.hash?.toLowerCase() !== expectedGenesisHash.toLowerCase()) throw fail('EVM_NETWORK_IDENTITY_MISMATCH');
    return true;
  }
  async function getBalance(owner, asset, tag = 'latest') {
    if (asset.kind === 'native') return integer(await call('eth_getBalance', [address(owner), tag])).toString();
    return ERC20.decodeFunctionResult('balanceOf', await call('eth_call', [{ to: asset.contract_address,
      data: ERC20.encodeFunctionData('balanceOf', [address(owner)]) }, tag]))[0].toString();
  }
  async function verifyToken(contract, decimals) {
    await verifyNetworkIdentity();
    const normalized = address(contract), code = await call('eth_getCode', [normalized, 'latest']);
    if (typeof code !== 'string' || code === '0x' || !/^0x(?:[a-f0-9]{2})+$/i.test(code)) throw fail('TOKEN_CONTRACT_NOT_FOUND');
    const actual = ERC20.decodeFunctionResult('decimals', await call('eth_call', [{ to: normalized, data: ERC20.encodeFunctionData('decimals') }, 'latest']))[0];
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36 || actual !== BigInt(decimals)) throw fail('TOKEN_DECIMALS_MISMATCH');
    return { contract: normalized, decimals, codeHash: keccak256(code) };
  }
  async function inspectToken(contract) {
    await verifyNetworkIdentity();
    const normalized = address(contract);
    const read = async method => {
      const raw=await call('eth_call',[{to:normalized,data:ERC20.encodeFunctionData(method)},'latest']);
      try{return ERC20.decodeFunctionResult(method,raw)[0];}catch(error){if(['name','symbol'].includes(method)&&/^0x[0-9a-f]{64}$/i.test(raw))return decodeBytes32String(raw);throw error;}
    };
    let name, symbol, decimals;
    try { [name,symbol,decimals] = await Promise.all(['name','symbol','decimals'].map(read)); }
    catch { throw fail('TOKEN_METADATA_UNAVAILABLE','This contract does not expose supported token metadata.',400); }
    if (typeof name !== 'string' || !name.trim() || name.length>120 || /[\u0000-\u001f\u007f]/.test(name) ||
        typeof symbol !== 'string' || !/^[A-Za-z0-9._-]{1,16}$/.test(symbol)) throw fail('INVALID_TOKEN_METADATA');
    const verified = await verifyToken(normalized,Number(decimals));
    return {...verified,name:name.trim(),symbol,networkId,chainId:config.chainId};
  }
  async function probeTokenLogs(contract) {
    await verifyNetworkIdentity();
    const tag='0x'+(await finalizedHeight()).toString(16);
    const logs=await call('eth_getLogs',[{fromBlock:tag,toBlock:tag,address:[address(contract)],topics:[ERC20.getEvent('Transfer').topicHash]}]);
    if(!Array.isArray(logs))throw fail('TOKEN_LOG_SUPPORT_REQUIRED');
    return true;
  }
  async function finalizedHeight() {
    const head = integer(await call('eth_blockNumber'));
    const depth = head >= BigInt(confirmations) ? head - BigInt(confirmations) : 0n;
    if (config.chainId === '1' || config.chainId === '137') {
      const finalized = await call('eth_getBlockByNumber', ['finalized', false]);
      const height = integer(finalized?.number);
      return height < depth ? height : depth;
    }
    return depth;
  }
  async function estimate({ from, to, asset, amountAtomic, nonce, sponsorEligible = false }) {
    await verifyNetworkIdentity();
    if (asset.kind === 'erc20') {
      const verified = await verifyToken(asset.contract_address,asset.decimals);
      if (verified.codeHash !== asset.code_hash) throw fail('TOKEN_IDENTITY_CHANGED');
    }
    const transfer = transferCall(asset, to, amountAtomic);
    const request = { from: address(from), to: transfer.to, value: hex(transfer.value), data: transfer.data };
    const gas = integer(await call('eth_estimateGas', [request]));
    const gasLimit = (gas * 120n + 99n) / 100n;
    if (gasLimit > BigInt(maxGasLimit)) throw fail('GAS_LIMIT_EXCEEDED');
    const fee = {};
    if (config.feeMode === 'eip1559') {
      const block = await call('eth_getBlockByNumber', ['latest', false]);
      const priority = integer(await call('eth_maxPriorityFeePerGas'));
      fee.maxPriorityFeePerGas = priority;
      fee.maxFeePerGas = integer(block.baseFeePerGas) * 2n + priority;
      fee.type = 2;
    } else { fee.gasPrice = integer(await call('eth_gasPrice')); fee.type = 0; }
    const maxFeeAtomic = gasLimit * (fee.gasPrice ?? fee.maxFeePerGas);
    amount(maxFeeAtomic.toString());
    const native = { kind: 'native' };
    const [available, nativeAvailable] = await Promise.all([getBalance(from, asset), getBalance(from, native)]);
    const shortOfGas = BigInt(nativeAvailable) < maxFeeAtomic + (asset.kind === 'native' ? BigInt(amountAtomic) : 0n);
    const sponsored = shortOfGas && sponsorEligible && paymaster && asset.kind === 'erc20' && address(to) === paymaster.sponsorship.payer;
    if (BigInt(available) < BigInt(amountAtomic) || shortOfGas && !sponsored) throw fail('INSUFFICIENT_BALANCE', 'Insufficient asset balance or native currency for gas');
    let nextNonce;
    if (sponsored) {
      nextNonce = integer(await paymaster.nonce({ ...request, gas: hex(gasLimit) }));
      fee.gasPrice = 0n;
    } else {
      nextNonce = nonce === undefined ? integer(await call('eth_getTransactionCount', [address(from), 'pending'])) : BigInt(nonce);
    }
    if (nextNonce > BigInt(Number.MAX_SAFE_INTEGER)) throw fail('NONCE_OUT_OF_RANGE');
    const tx = Transaction.from({ ...transfer, value: BigInt(transfer.value), chainId: BigInt(config.chainId), nonce: Number(nextNonce), gasLimit, ...fee });
    return { unsigned: tx.unsignedSerialized, unsignedHash: tx.unsignedHash, nonce: tx.nonce, gasLimit: gasLimit.toString(), maxFeeAtomic: maxFeeAtomic.toString(), amountAtomic, availableAtomic: available, nativeAvailableAtomic: nativeAvailable,
      ...(sponsored ? { sponsorship: paymaster.sponsorship } : {}) };
  }
  return Object.freeze({ networkId, family: 'evm', chainId: config.chainId, call, verifyNetworkIdentity, getBalance, verifyToken, inspectToken, probeTokenLogs, estimate, sponsorAddress: paymaster?.sponsorship.payer,...(scannerLogRangeEnabled?{scanTransferLogsRange}:{}),
    async head() { return integer(await call('eth_blockNumber')); },
    finalizedHeight,
    async receipt(hash) { return call('eth_getTransactionReceipt', [hash]); },
    async broadcast(raw, sponsorship) {
      await verifyNetworkIdentity();
      const tx = Transaction.from(raw);
      if (!tx.isSigned() || tx.chainId.toString() !== config.chainId) throw fail('INVALID_SIGNED_TRANSACTION');
      if (sponsorship && (!paymaster || tx.type !== 0 || tx.gasPrice !== 0n)) throw fail('BSC_PAYMASTER_POLICY_MISMATCH');
      if (!sponsorship && tx.type === 0 && tx.gasPrice === 0n) throw fail('BSC_PAYMASTER_POLICY_MISMATCH');
      const hash = sponsorship ? await paymaster.broadcast(raw, sponsorship) : await call('eth_sendRawTransaction', [raw]);
      if (typeof hash !== 'string' || hash.toLowerCase() !== tx.hash.toLowerCase()) throw fail('BROADCAST_HASH_MISMATCH');
      return hash;
    }
  });
}
