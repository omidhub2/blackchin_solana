import { useEffect, useRef, useState } from "react";
import { X, ShieldCheck } from "lucide-react";
import { assets, networks, Order, details, fmt, amount, Book } from "./model";
import type { Translate } from "./trade";
export type Action = "deposit" | "withdraw" | "security" | "review" | "alerts";
export function Actions({
  t,
  action,
  close,
  order,
  book,
  mfa,
  enable,
  approve,
  alerts,
  childrenByChain,
  initialAsset,
  preferredNetwork,
}: {
  t: Translate;
  initialAsset: string;
  preferredNetwork: string;
  action: Action;
  close: () => void;
  order?: Order;
  book: Book;
  mfa: boolean;
  enable: () => void;
  approve: (message: string) => void;
  alerts: string[];
  childrenByChain: Record<string, string>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const chains = assets.find((asset) => asset.id === initialAsset)!.chains;
  const [coin, set] = useState(initialAsset),
    [chain, network] = useState(
      chains.includes(preferredNetwork) ? preferredNetwork : chains[0],
    ),
    [sum, edit] = useState(""),
    [code, enter] = useState(""),
    [result, show] = useState("");
  const bank = coin === "TMN",
    deposit = action === "deposit",
    transfer = deposit || action === "withdraw";
  const [expiry] = useState(() => Date.now() + 30000),
    [left, tick] = useState(30);
  useEffect(() => {
    ref.current?.showModal();
    const timer = setInterval(
      () => tick(Math.max(0, Math.ceil((expiry - Date.now()) / 1000))),
      500,
    );
    return () => clearInterval(timer);
  }, [expiry]);
  const title = {
    deposit: t("واریز", "Deposit"),
    withdraw: t("برداشت", "Withdraw"),
    security: t("امنیت حساب", "Security"),
    review: t("بازبینی سفارش", "Review order"),
    alerts: t("اعلان‌ها", "Notifications"),
  }[action];
  const auth = (
    <>
      <label>
        {t(
          "فقط عبارت DEMO را وارد کنید. کد واقعی وارد نکنید.",
          "Type DEMO only. Never enter a real code.",
        )}
        <input
          aria-label="Demo MFA"
          autoComplete="off"
          dir="ltr"
          value={code}
          maxLength={4}
          onChange={(e) =>
            enter(e.target.value.replace(/[^a-z]/gi, "").toUpperCase())
          }
        />
      </label>
    </>
  );
  const disabled =
    code !== "DEMO" ||
    (action === "review" && !left) ||
    (transfer &&
      (bank || !deposit) &&
      (!amount(sum) ||
        (!deposit && amount(sum) > (book.funds[coin] ?? 0n)) ||
        (bank && amount(sum) % 100000000n !== 0n)));
  const d = order && details(order);
  return (
    <dialog ref={ref} onCancel={close} aria-label={title}>
      <h2>
        {title}
        <button aria-label="Close" onClick={close}>
          <X />
        </button>
      </h2>
      {action === "alerts" ? (
        alerts.map((a, i) => <p key={i}>{a}</p>)
      ) : !mfa ? (
        <>
          <ShieldCheck size={42} />
          <h3>
            {t("فعال‌سازی تأیید دومرحله‌ای آزمایشی", "Enable simulated MFA")}
          </h3>
          <p>
            {t(
              "برای واریز، برداشت و معامله ابتدا تأیید دومرحله‌ای را فعال کنید. این پیش‌نمایش به Authenticator متصل نیست.",
              "Deposits, withdrawals and trades require MFA. This demo is not connected to Authenticator.",
            )}
          </p>
          {auth}
          <button
            className="primary wide"
            disabled={code !== "DEMO"}
            onClick={() => {
              enter("");
              enable();
            }}
          >
            {t("فعال‌سازی آزمایشی", "Enable demo MFA")}
          </button>
        </>
      ) : action === "security" ? (
        <>
          <p className="up">
            {t("تأیید دومرحله‌ای آزمایشی فعال است", "Demo MFA enabled")}
          </p>
          <p>
            {t(
              "احراز هویت و حساب بانکی نمونه",
              "Demo identity and bank account",
            )}{" "}
            · •••• 4821
          </p>
        </>
      ) : result ? (
        <>
          <h3>{t("شناسهٔ آزمایشی واریز", "Demo deposit ID")}</h3>
          <code>{result}</code>
          <p>
            {t(
              "این شناسه آدرس واقعی نیست. وجه ارسال نکنید.",
              "Invalid on chain. Do not send funds.",
            )}
          </p>
        </>
      ) : (
        <>
          {action === "review" && order && d && (
            <>
              {order.network && <p>{networks[order.network]}</p>}
              <h3 dir="ltr">
                {fmt(order.qty)} {order.asset} × {fmt(order.price)}{" "}
                {order.quote}
              </h3>
              <p>
                {t("پرداخت", "Pay")}{" "}
                <bdi>
                  {fmt(d.debit)} {d.from}
                </bdi>
              </p>
              <p>
                {t("دریافت", "Receive")}{" "}
                <bdi>
                  {fmt(d.credit)} {d.to}
                </bdi>
              </p>
              <p>
                {t("کارمزد", "Fee")}{" "}
                <bdi>
                  {fmt(d.fee)} {order.quote}
                </bdi>
              </p>
              <p>
                {order.status === "open"
                  ? t("رزرو برای سفارش باز", "Reserve for open order")
                  : t("اجرای آزمایشی فوری", "Instant demo fill")}{" "}
                ·{" "}
                {left
                  ? t("زمان باقی‌مانده", "Expires in") + " " + left + "s"
                  : t(
                      "زمان تمام شد. دوباره قیمت بگیرید.",
                      "Expired. Request another quote.",
                    )}
              </p>
            </>
          )}
          {transfer && (
            <>
              <label>
                {t("دارایی", "Asset")}
                <select
                  value={coin}
                  onChange={(e) => {
                    set(e.target.value);
                    network(
                      assets.find((a) => a.id === e.target.value)?.chains[0] ??
                        "",
                    );
                    edit("");
                  }}
                >
                  <option value="TMN">{t("تومان", "TMN")}</option>
                  {assets.map((a) => (
                    <option key={a.id}>{a.id}</option>
                  ))}
                </select>
              </label>
              {bank ? (
                <p>
                  {t(
                    "حساب بانکی نمونهٔ تأییدشده",
                    "Verified demo bank account",
                  )}{" "}
                  •••• 4821
                </p>
              ) : (
                <label>
                  {t("شبکه", "Network")}
                  <select
                    value={chain}
                    onChange={(e) => network(e.target.value)}
                  >
                    {assets
                      .find((a) => a.id === coin)!
                      .chains.map((c) => (
                        <option value={c} key={c}>
                          {networks[c]}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {(!deposit || bank) && (
                <label>
                  {t("مبلغ", "Amount")} ({coin})
                  <input
                    dir="ltr"
                    inputMode="decimal"
                    value={sum}
                    onChange={(e) => edit(e.target.value)}
                  />
                </label>
              )}
              {!deposit && !bank && (
                <p>
                  {t("مقصد نمونه", "Sample recipient")} · DEMO-{chain}
                </p>
              )}
              <p>
                {t(
                  "فقط پیش‌نمایش است. پول و موجودی تغییر نمی‌کند.",
                  "Preview only. No funds or balances will change.",
                )}
              </p>
            </>
          )}
          {auth}
          <button
            className="primary wide"
            disabled={disabled}
            onClick={() => {
              if (action === "review" && Date.now() >= expiry) return;
              if (deposit && !bank) {
                childrenByChain[chain] ??=
                  "DEMO-" + chain + "-" + crypto.randomUUID().slice(0, 8);
                show(childrenByChain[chain]);
                return;
              }
              approve(
                title +
                  " · " +
                  (order && action === "review" ? order.asset : coin),
              );
            }}
          >
            {t("تأیید آزمایشی", "Confirm simulation")}
          </button>
        </>
      )}
    </dialog>
  );
}
