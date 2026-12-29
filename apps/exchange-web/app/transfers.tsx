import { useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Check,
  Clock3,
  CreditCard,
  Landmark,
  ShieldCheck,
  Wallet,
  Zap,
} from "lucide-react";
import { amount, assets, fmt, networks, raw, unit } from "./model";
import type { Book } from "./model";
import type { Translate } from "./trade";

type TransferMode = "deposit" | "withdraw";
type TransferKind = "fiat" | "crypto" | "internal";
export type TransferRecord = {
  id: string;
  mode: TransferMode;
  kind: TransferKind;
  asset: string;
  quantity: bigint;
  destination: string;
  method?: string;
  created: number;
};

const methods = [
  { id: "card", fa: "کارت به کارت", en: "Card transfer", icon: CreditCard },
  { id: "direct", fa: "واریز مستقیم", en: "Direct deposit", icon: Zap },
  { id: "account", fa: "حساب به حساب", en: "Bank transfer", icon: Landmark },
  { id: "paya", fa: "پایا", en: "PAYA", icon: Clock3 },
] as const;

export function Transfers({
  t,
  mode,
  initialAsset,
  preferredNetwork,
  book,
  mfa,
  security,
  issued,
  history,
  record,
}: {
  t: Translate;
  mode: TransferMode;
  initialAsset?: string;
  preferredNetwork: string;
  book: Book;
  mfa: boolean;
  security: () => void;
  issued: Record<string, string>;
  history: TransferRecord[];
  record: (item: TransferRecord) => void;
}) {
  const deposit = mode === "deposit";
  const [kind, setKind] = useState<TransferKind>(
    initialAsset ? "crypto" : "fiat",
  );
  const [coin, setCoin] = useState(initialAsset ?? "USDT");
  const [chain, setChain] = useState(() => {
    const choices = assets.find(
      (a) => a.id === (initialAsset ?? "USDT"),
    )!.chains;
    return choices.includes(preferredNetwork) ? preferredNetwork : choices[0];
  });
  const [sum, edit] = useState("");
  const [method, setMethod] = useState<(typeof methods)[number]["id"]>("card");
  const [destination, setDestination] = useState("");
  const [code, setCode] = useState("");
  const [result, setResult] = useState("");
  const cryptoDeposit = deposit && kind === "crypto";
  const symbol = kind === "fiat" ? "TMN" : coin;
  const currency = kind === "fiat" ? t("تومان", "TMN") : coin;
  const available = book.funds[symbol] ?? 0n;
  const quantity = amount(sum);
  const fee = !deposit && kind === "fiat" && quantity ? 1000n * unit : 0n;
  const validAmount =
    quantity > fee && (kind !== "fiat" || quantity % unit === 0n);
  const needsDestination = !cryptoDeposit;
  const sufficient = deposit || quantity <= available;
  const routeName = kind === "crypto" ? networks[chain] : destination;
  const selectedMethod = methods.find((entry) => entry.id === method)!;
  const markers = [
    { id: "fiat", label: t("تومان", "Toman"), icon: Banknote },
    { id: "crypto", label: t("رمزارز", "Crypto"), icon: Wallet },
    { id: "internal", label: t("داخلی", "Internal"), icon: ArrowUpRight },
  ] as const;
  const activity = history.filter(
    (item) => item.mode === mode && item.kind === kind,
  );
  function resetResult() {
    setResult("");
    setCode("");
  }
  function changeKind(next: TransferKind) {
    setKind(next);
    edit("");
    setDestination("");
    resetResult();
  }
  function confirm() {
    if (
      !mfa ||
      code !== "DEMO" ||
      (!cryptoDeposit && (!validAmount || !sufficient || !destination))
    )
      return;
    if (cryptoDeposit) {
      issued[chain] ??=
        "DEMO-" + chain + "-" + globalThis.crypto.randomUUID().slice(0, 8);
      setResult(issued[chain]);
    } else {
      record({
        id: globalThis.crypto.randomUUID(),
        mode,
        kind,
        asset: symbol,
        quantity,
        destination:
          kind === "crypto"
            ? destination + " · " + networks[chain]
            : destination,
        method: deposit && kind === "fiat" ? method : undefined,
        created: Date.now(),
      });
      setResult(
        t(
          "درخواست آزمایشی به تاریخچه اضافه شد.",
          "Demo request added to history.",
        ),
      );
    }
    setCode("");
  }
  const enabled =
    mfa &&
    code === "DEMO" &&
    (cryptoDeposit || (validAmount && sufficient && !!destination));
  return (
    <>
      <div className="transfer-intro">
        <div className="transfer-emblem">
          {deposit ? <ArrowDownLeft /> : <ArrowUpRight />}
        </div>
        <div>
          <h2>
            {deposit
              ? t("افزودن به کیف پول", "Add to wallet")
              : t("انتقال از کیف پول", "Send from wallet")}
          </h2>
          <small>
            {t(
              "شبیه‌سازی انتقال برای تومان، رمزارز و حساب داخلی",
              "Simulated transfers for toman, crypto and internal accounts",
            )}
          </small>
        </div>
      </div>
      <div
        className="transfer-types"
        role="group"
        aria-label={t("نوع انتقال", "Transfer type")}
      >
        {markers.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className="network-tile"
            aria-pressed={kind === id}
            onClick={() => changeKind(id)}
          >
            <Icon />
            <span>{label}</span>
            {kind === id && <Check size={16} />}
          </button>
        ))}
      </div>
      <div className="transfer-layout">
        <section className="card transfer-form">
          <h2>
            {deposit
              ? t("جزئیات واریز", "Deposit details")
              : t("جزئیات برداشت", "Withdrawal details")}
          </h2>
          {kind !== "fiat" && (
            <div className="transfer-fields">
              <label>
                {t("دارایی", "Asset")}
                <select
                  value={coin}
                  onChange={(e) => {
                    const value = e.target.value;
                    const choices = assets.find((a) => a.id === value)!.chains;
                    setCoin(value);
                    if (!choices.includes(chain)) setChain(choices[0]);
                    edit("");
                    resetResult();
                  }}
                >
                  {assets.map((asset) => (
                    <option key={asset.id}>{asset.id}</option>
                  ))}
                </select>
              </label>
              {kind === "crypto" && (
                <label>
                  {t("شبکه", "Network")}
                  <select
                    value={chain}
                    onChange={(e) => {
                      setChain(e.target.value);
                      resetResult();
                    }}
                  >
                    {assets
                      .find((a) => a.id === coin)!
                      .chains.map((id) => (
                        <option key={id} value={id}>
                          {networks[id]}
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>
          )}
          {!cryptoDeposit && (
            <>
              <label>
                {t("مبلغ", "Amount")} · {currency}
                <input
                  dir="ltr"
                  inputMode={kind === "fiat" ? "numeric" : "decimal"}
                  value={sum}
                  onChange={(e) => {
                    edit(e.target.value);
                    resetResult();
                  }}
                  placeholder="0"
                />
              </label>
              {!deposit && (
                <>
                  {kind === "fiat" && (
                    <div className="transfer-amounts">
                      {["1000000", "10000000", "100000000"].map((value) => (
                        <button
                          key={value}
                          onClick={() => {
                            edit(value);
                            resetResult();
                          }}
                        >
                          {fmt(amount(value))}
                        </button>
                      ))}
                      <button
                        onClick={() => {
                          edit(raw((available / unit) * unit));
                          resetResult();
                        }}
                      >
                        {t("حداکثر", "Max")}
                      </button>
                    </div>
                  )}
                  <div className="between small">
                    {t("موجودی قابل برداشت", "Available to withdraw")}{" "}
                    <bdi>
                      {fmt(available)} {currency}
                    </bdi>
                  </div>
                  {!sufficient && (
                    <small className="down">
                      {t("موجودی کافی نیست.", "Insufficient balance.")}
                    </small>
                  )}
                </>
              )}
              {needsDestination && (
                <label>
                  {kind === "fiat"
                    ? deposit
                      ? t("حساب مبدأ", "Source account")
                      : t("شبای مقصد", "Destination IBAN")
                    : kind === "internal"
                      ? t("حساب داخلی نمونه", "Demo internal account")
                      : t("گیرندهٔ نمونه", "Demo recipient")}
                  <select
                    value={destination}
                    onChange={(e) => {
                      setDestination(e.target.value);
                      resetResult();
                    }}
                  >
                    <option value="">
                      {t("انتخاب کنید", "Select an option")}
                    </option>
                    {kind === "fiat" ? (
                      <option value="IR•• •••• 4821">IR•• •••• 4821</option>
                    ) : (
                      <option
                        value={
                          kind === "internal" ? "DEMO-100249" : "DEMO-RECIPIENT"
                        }
                      >
                        {kind === "internal" ? "DEMO-100249" : "DEMO-RECIPIENT"}
                      </option>
                    )}
                  </select>
                </label>
              )}
            </>
          )}
          {deposit && kind === "fiat" && (
            <>
              <h3>{t("روش واریز", "Deposit method")}</h3>
              <div
                className="transfer-methods"
                role="group"
                aria-label={t("روش واریز", "Deposit method")}
              >
                {methods.map(({ id, fa, en, icon: Icon }) => (
                  <button
                    key={id}
                    aria-pressed={method === id}
                    onClick={() => {
                      setMethod(id);
                      resetResult();
                    }}
                  >
                    <Icon size={18} />
                    {t(fa, en)}
                  </button>
                ))}
              </div>
            </>
          )}
          {result && (
            <div className="transfer-result" role="status">
              {cryptoDeposit ? (
                <>
                  <b>{t("شناسهٔ آزمایشی واریز", "Demo deposit ID")}</b>
                  <code dir="ltr">{result}</code>
                  <small>
                    {t(
                      "برای ارسال وجه معتبر نیست.",
                      "Invalid for sending funds.",
                    )}
                  </small>
                </>
              ) : (
                result
              )}
            </div>
          )}
        </section>
        <section className="card transfer-summary">
          <h2>{t("خلاصه انتقال", "Transfer summary")}</h2>
          <dl>
            <div>
              <dt>{t("دارایی", "Asset")}</dt>
              <dd>{currency}</dd>
            </div>
            <div>
              <dt>{t("مسیر", "Route")}</dt>
              <dd>
                <bdi>{routeName || "—"}</bdi>
              </dd>
            </div>
            {!deposit && kind === "crypto" && (
              <div>
                <dt>
                  {t("\u06af\u06cc\u0631\u0646\u062f\u0647", "Recipient")}
                </dt>
                <dd>
                  <bdi>{destination || "\u2014"}</bdi>
                </dd>
              </div>
            )}
            {!cryptoDeposit && (
              <div>
                <dt>{t("مبلغ", "Amount")}</dt>
                <dd>
                  <bdi>
                    {fmt(quantity)} {currency}
                  </bdi>
                </dd>
              </div>
            )}
            {deposit && kind === "fiat" && (
              <div>
                <dt>{t("روش", "Method")}</dt>
                <dd>{t(selectedMethod.fa, selectedMethod.en)}</dd>
              </div>
            )}
            {!deposit && (
              <>
                <div>
                  <dt>{t("کارمزد نمونه", "Demo fee")}</dt>
                  <dd>
                    <bdi>
                      {fmt(fee)} {currency}
                    </bdi>
                  </dd>
                </div>
                <div>
                  <dt>{t("دریافتی", "Net amount")}</dt>
                  <dd>
                    <bdi>
                      {fmt(quantity > fee ? quantity - fee : 0n)} {currency}
                    </bdi>
                  </dd>
                </div>
              </>
            )}
          </dl>
          {mfa ? (
            <>
              <label>
                {t("عبارت آزمایشی DEMO", "Demo confirmation phrase DEMO")}
                <input
                  aria-label="Demo MFA"
                  value={code}
                  autoComplete="off"
                  maxLength={4}
                  dir="ltr"
                  onChange={(e) =>
                    setCode(
                      e.target.value.replace(/[^a-z]/gi, "").toUpperCase(),
                    )
                  }
                />
              </label>
              <button
                type="button"
                className="primary wide"
                onClick={confirm}
                disabled={!enabled}
              >
                {cryptoDeposit
                  ? t("دریافت شناسه آزمایشی", "Get demo deposit ID")
                  : t("تأیید آزمایشی", "Confirm simulation")}
              </button>
            </>
          ) : (
            <button className="primary wide" onClick={security}>
              <ShieldCheck size={18} />
              {t("فعال‌سازی تأیید دومرحله‌ای آزمایشی", "Enable demo MFA")}
            </button>
          )}
        </section>
      </div>
      <section className="card transfer-history">
        <h2>
          <span>
            {deposit
              ? t("واریزهای اخیر", "Recent deposits")
              : t("برداشت‌های اخیر", "Recent withdrawals")}
          </span>
          <Clock3 size={19} />
        </h2>
        {activity.length ? (
          <ul>
            {activity.map((item) => {
              const method = methods.find((entry) => entry.id === item.method);
              return (
                <li key={item.id}>
                  <div>
                    <strong>
                      <bdi>
                        {fmt(item.quantity)} {item.asset}
                      </bdi>
                    </strong>
                    <small>
                      <bdi>{item.destination}</bdi>
                      {method && <> / {t(method.fa, method.en)}</>}
                    </small>
                  </div>
                  <span className="demo">{t("ثبت آزمایشی", "Simulated")}</span>
                  <time dateTime={new Date(item.created).toISOString()}>
                    {new Date(item.created).toLocaleTimeString(
                      t("fa-IR", "en-US"),
                      { hour: "2-digit", minute: "2-digit" },
                    )}
                  </time>
                </li>
              );
            })}
          </ul>
        ) : (
          <p>
            {t(
              "هنوز انتقالی برای این بخش ثبت نشده است.",
              "No transfers recorded here yet.",
            )}
          </p>
        )}
      </section>
    </>
  );
}
