// Logos from trustwallet/assets, matched to the registered BSC contract.
const bscContracts = new Set([
  "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82",
  "0x1ce0c2827e2ef14d5c4f29a091d735a204794041",
  "0x1d2f0da169ceb9fc7b3144628db156f3f6c60dbe",
  "0x2170ed0880ac9a755fd29b2688956bd959f933f8",
  "0x3ee2200efb3400fabb9aacf31297cbdd1d435d47",
  "0x4338665cbb7b2485a8855a139b75d5e34ab0db94",
  "0x4b0f1812e5df2a09796481ff14017e6005508003",
  "0x55d398326f99059ff775485246999027b3197955",
  "0x570a5d26f7765ecb712c0924e4de545b89fd43df",
  "0x7083609fce4d1d8dc0c979aab8c869ea2c873402",
  "0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c",
  "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
  "0x8ff795a6f4d97e7887c79bea79aba5cc76444adf",
  "0xba2ae424d960c26247dd6c32edc70b295c744c43",
  "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
  "0xc5f0f7b66764f6ec8c8dff7ba683102295e16409",
  "0xc748673057861a797275cd8a068abb95a902e8de",
  "0xcf6bb5389c92bdda8a3747ddb454cb7a64626c63",
  "0xf8a0bf9cf54bb92f17374d9e9a321e6a111a51bd",
  "0xfb5b838b6cfeedc2873ab27866079ac55363d37e"
]);

export function assetIconSource(networkId: string, asset: {kind: string; contract: string | null}) {
  if (asset.kind === 'native') return '/networks/' + networkId + '.png';
  const contract = asset.contract?.toLowerCase();
  if (networkId === 'bsc-mainnet' && contract && bscContracts.has(contract)) {
    return '/networks/tokens/bsc/' + contract + '.png';
  }
  return null;
}
