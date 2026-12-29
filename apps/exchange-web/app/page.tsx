"use client";
export {default} from "./live-exchange";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  LayoutDashboard,
  ChartNoAxesCombined,
  Wallet,
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  ChartCandlestick,
  ClipboardList,
  ShieldCheck,
  Sun,
  Moon,
  Bell,
  Star,
  Search,
  Eye,
  EyeOff,
  Menu,
  ChevronLeft,
  ChevronRight,
  TrendingUp,
  Gift,
  Headphones,
  Languages,
  UserRound,
  LogOut,
} from "lucide-react";
import {
  assets,
  base,
  unit,
  fmt,
  initial,
  submit,
  cancel,
  reserved,
  rate,
  Order,
  networks,
} from "./model";
import { Line } from "./charts";
import { useFeed, Level, Snapshot, units } from "./feed";
import { Trade } from "./trade";
import { Actions, Action } from "./actions";
import { NetworkPicker } from "./network-picker";
import { AssetCards } from "./asset-cards";
import { Transfers, type TransferRecord } from "./transfers";
import { Account, initialAccount } from "./account";
import { Tickets, type SupportTicket } from "./tickets";
import { SplashScreen } from "./splash";
import { PriceTicker } from "./price-ticker";
const pages = [
  "home",
  "markets",
  "trade",
  "convert",
  "wallet",
  "orders",
  "invite",
  "help",
  "deposit",
  "withdraw",
  "profile",
  "security",
];
export function ExchangePreview() {
  const [launching,setLaunching]=useState(true);
  useEffect(()=>{const timer=setTimeout(()=>setLaunching(false),3000);return ()=>clearTimeout(timer)},[]);
  const [signedOut, setSignedOut] = useState(false);
  const [en, lang] = useState(false),
    [dark, theme] = useState(true),
    [page, set] = useState(0),
    [drawer, menu] = useState(false);
  const t = useCallback((fa: string, eng: string) => (en ? eng : fa), [en]);
  const [hidden, hide] = useState(false),
    [range, period] = useState(1),
    [fiat, currency] = useState(true);
  const [filter, tab] = useState(0),
    [query, search] = useState(""),
    [favorites, star] = useState(["ETH", "USDT"]),
    [zero, toggle] = useState(true);
  const summary = useFeed<Snapshot>(signedOut ? "" : "prices");
  const [network, setNetwork] = useState("");
  const [depositAsset, setDepositAsset] = useState<string>();
  const tradable = assets.filter(
    (asset) => !network || asset.chains.includes(network),
  );
  const [symbol, select] = useState("ETH"),
    [quote, settle] = useState("TMN"),
    [book, update] = useState(initial);
  const pair = symbol + quote;
  const tradePage = !signedOut && [0, 2, 3].includes(page);
  const trades = useFeed<(Level & { buy: boolean; time: string })[]>(
    tradePage ? "trades&pair=" + pair : "",
  );
  const feed = { ...summary, value: summary.value && { ...summary.value } };
  if (tradePage && feed.value?.[pair]) {
    const latest = trades.value?.[0];
    if (latest) {
      feed.value[pair] = { ...feed.value[pair], last: latest.price };
      feed.at = Date.parse(latest.time);
    } else delete feed.value[pair];
  }
  const [modal, open] = useState<Action>(),
    [pending, review] = useState<Order>(),
    [mfa, enable] = useState(false),
    [unread, badge] = useState(true);
  const [account, setAccount] = useState(initialAccount);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [transfers, setTransfers] = useState<TransferRecord[]>([]);
  const [alerts, notify] = useState<string[]>([]),
    [toast, message] = useState(""),
    childrenByChain = useRef<Record<string, string>>({});
  const names = [
    t("نمای کلی", "Overview"),
    t("بازارها", "Markets"),
    t("معامله آنلاین", "Spot trading"),
    t("خرید و فروش سریع", "Quick trade"),
    t("کیف پول", "Wallet"),
    t("سفارش‌های من", "My orders"),
    t("دعوت دوستان", "Referrals"),
    t("پشتیبانی", "Support"),
    t("\u0648\u0627\u0631\u06cc\u0632", "Deposit"),
    t("\u0628\u0631\u062f\u0627\u0634\u062a", "Withdraw"),
  ];
  names.push(t("پروفایل", "Profile"), t("امنیت", "Security"));
  const icons = [
    LayoutDashboard,
    ChartNoAxesCombined,
    ChartCandlestick,
    ArrowLeftRight,
    Wallet,
    ClipboardList,
    Gift,
    Headphones,
    ArrowDownLeft,
    ArrowUpRight,
    UserRound,
    ShieldCheck,
  ];
  useEffect(() => {
    function route() {
      set(Math.max(0, pages.indexOf(location.hash.slice(1))));
      menu(false);
      search("");
      tab(0);
      window.scrollTo(0, 0);
      document.querySelector("main")?.scrollTo(0, 0);
    }
    route();
    lang(localStorage.exchangeLang === "en");
    theme(localStorage.exchangeTheme !== "light");
    window.addEventListener("hashchange", route);
    return () => window.removeEventListener("hashchange", route);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.exchangeTheme = dark ? "dark" : "light";
  }, [dark]);
  useEffect(() => {
    document.documentElement.dir = en ? "ltr" : "rtl";
    document.documentElement.lang = en ? "en" : "fa";
  }, [en]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => message(""), 2600);
    return () => clearTimeout(id);
  }, [toast]);
  function go(i: number) {
    menu(false);
    location.hash = pages[i];
  }
  function choose(s: string) {
    select(s);
    if (s === "USDT") settle("TMN");
  }
  function chooseNetwork(id: string) {
    setNetwork(id);
    if (!id || assets.find((asset) => asset.id === symbol)?.chains.includes(id))
      return;
    const candidates = assets.filter((asset) => asset.chains.includes(id));
    choose(
      candidates.find((asset) => asset.id !== "USDT")?.id ?? candidates[0].id,
    );
  }
  function deposit(asset?: string) {
    setDepositAsset(asset);
    go(8);
  }
  function tradeAsset(asset: string) {
    choose(asset);
    go(2);
  }
  function log(s: string) {
    notify((a) => [s, ...a]);
    badge(true);
    message(s);
  }
  const total = (id: string) => (book.funds[id] ?? 0n) + reserved(book, id);
  const valued =
    assets.every((a) => !total(a.id) || feed.value?.[a.id + "TMN"]) &&
    !!feed.value?.USDTTMN;
  const worth = ["TMN", ...assets.map((a) => a.id)].reduce(
    (v, id) =>
      v +
      (total(id) *
        (id === "TMN" ? unit : units(feed.value?.[id + "TMN"]?.last))) /
        unit,
    0n,
  );
  const home = page === 0,
    wallet = page === 4;
  const list = tradable
    .map((a) => ({
      ...a,
      change: feed.value?.[a.id + (fiat ? "TMN" : "USDT")]?.change ?? 0,
    }))
    .filter(
      (a) =>
        (!wallet || !zero || total(a.id) > 0n) &&
        (wallet || filter !== 1 || favorites.includes(a.id)) &&
        (a.id + a.en + a.fa).toLowerCase().includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => (filter === 2 && !wallet ? b.change - a.change : 0));
  const money = fiat ? t("تومان", "TMN") : "USDT";
  if (signedOut)
    return (
      <div className={"shell signed-out " + (dark ? "dark" : "light")}>
        <section className="card">
          <div className="brand" dir={en ? "ltr" : "rtl"}>
            <span className="brand-symbol">
              <img src="/brand/symbol.png" alt="" />
            </span>
            <span className="exchange-logo" dir="ltr">
              <span className="brand-wordmark">
                <img src="/brand/wordmark.png" alt="Walwel" />
              </span>
              <span>EXCHANGE</span>
            </span>
          </div>
          <h1>{t("نشست پیش‌نمایش پایان یافت", "Preview session ended")}</h1>
          <button className="primary" onClick={() => window.location.reload()}>
            {t("ورود مجدد", "Enter again")}
          </button>
        </section>
      </div>
    );
  return (
    <div
      className={
        "shell " +
        (dark ? "dark" : "light") +
        (page === 2 ? " trading-workspace" : "")
      }
    >
      {launching&&<SplashScreen t={t}/>}
      <div className="exchange-workspace" inert={launching} aria-hidden={launching||undefined}>
      {drawer && (
        <button
          aria-label="Close menu"
          className="scrim"
          onClick={() => menu(false)}
        />
      )}
      <aside className={drawer ? "show" : ""}>
        <div className="brand" dir={en ? "ltr" : "rtl"}>
          <span className="brand-symbol">
            <img src="/brand/symbol.png" alt="" />
          </span>
          <span className="exchange-logo" dir="ltr">
            <span className="brand-wordmark">
              <img src="/brand/wordmark.png" alt="Walwel" />
            </span>
            <span>EXCHANGE</span>
          </span>
        </div>
        <button className="wallet-personal" onClick={() => go(10)}>
          <strong>O</strong>
          <div>
            <strong>{t("حساب شخصی", "Personal account")}</strong>
            <small>{account.displayName}</small>
          </div>
          <ShieldCheck size={16} />
        </button>
        <nav>
          {[0, 1, 2, 3, 4, 8, 9, 5, 10, 11, 6, 7].map((i) => {
            const Icon = icons[i];
            return (
              <div key={i}>
                {[0, 4, 6].includes(i) && (
                  <small>
                    {i === 0
                      ? t("صرافی", "Exchange")
                      : i === 4
                        ? t("دارایی‌ها", "Assets")
                        : t("بیشتر", "More")}
                  </small>
                )}
                <a
                  href={"#" + pages[i]}
                  onClick={() => {
                    menu(false);
                    if (i === 8) setDepositAsset(undefined);
                  }}
                  aria-current={page === i ? "page" : undefined}
                  className={page === i ? "active" : ""}
                >
                  <Icon />
                  {names[i]}
                  {page === i && (
                    <span className="nav-indicator" aria-hidden="true" />
                  )}
                </a>
              </div>
            );
          })}
        </nav>
        <div className="sidebar-bottom">
          <button
            className="sign-out"
            onClick={() => {
              menu(false);
              open(undefined);
              setSignedOut(true);
            }}
          >
            <LogOut size={18} />
            {t("خروج", "Sign out")}
          </button>
        </div>
      </aside>
      <main>
        <header>
          <div className="row">
            <button
              className="mobile"
              aria-label="Menu"
              onClick={() => menu(true)}
            >
              <Menu />
            </button>
            <h1>{names[page]}</h1>
            <span className="demo">{t("آزمایشی", "Demo")}</span>
          </div>
          <div className="row tools">
            <button
              aria-label="Language"
              onClick={() => {
                localStorage.exchangeLang = en ? "fa" : "en";
                lang(!en);
              }}
            >
              <Languages />
              {en ? "فا" : "EN"}
            </button>
            <button
              aria-label="Theme"
              onClick={() => {
                localStorage.exchangeTheme = dark ? "light" : "dark";
                theme(!dark);
              }}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
            <button
              aria-label="Alerts"
              onClick={() => {
                open("alerts");
                badge(false);
              }}
            >
              <Bell />
              {unread && <i />}
            </button>
            <button
              aria-label="Security"
              className={mfa ? "up" : ""}
              onClick={() => go(11)}
            >
              <ShieldCheck />
            </button>
          </div>
        </header>
        <article>
          {(page === 10 || page === 11) && (
            <Account
              t={t}
              security={page === 11}
              account={account}
              update={setAccount}
              mfa={mfa}
              enableMfa={() => open("security")}
              notice={message}
            />
          )}
          {page === 7 && (
            <Tickets t={t} tickets={tickets} update={setTickets} />
          )}
          {(page === 8 || page === 9) && (
            <Transfers
              key={page + ":" + (depositAsset ?? "")}
              t={t}
              mode={page === 8 ? "deposit" : "withdraw"}
              initialAsset={page === 8 ? depositAsset : undefined}
              preferredNetwork={network}
              book={book}
              mfa={mfa}
              security={() => open("security")}
              issued={childrenByChain.current}
              history={transfers}
              record={(item) => setTransfers((items) => [item, ...items])}
            />
          )}
          {(home || wallet) && (
            <section className="card portfolio">
              <div className="summary">
                <div className="row muted">
                  {t("ارزش کل دارایی‌ها", "Total portfolio value")}
                  <button
                    aria-label="Balance visibility"
                    onClick={() => hide(!hidden)}
                  >
                    {hidden ? <EyeOff /> : <Eye />}
                  </button>
                </div>
                <div className="value">
                  <b dir="ltr">
                    {hidden
                      ? "••••••"
                      : valued
                        ? fmt(
                            fiat
                              ? worth
                              : (worth * unit) /
                                  units(feed.value?.USDTTMN.last),
                            fiat ? 0 : 2,
                          )
                        : "—"}
                  </b>
                  <button onClick={() => currency(!fiat)}>
                    {money}
                    <ArrowLeftRight size={14} />
                  </button>
                </div>
                <div className="row small">
                  <span className="gain" dir="ltr">
                    <TrendingUp size={16} /> +
                    {["0.72", "2.84", "6.91", "14.32"][range]}%
                  </span>
                  {t("تغییر در بازه انتخابی", "Period change")}
                </div>
                <div className="actions">
                  <button className="primary" onClick={() => deposit()}>
                    <ArrowDownLeft />
                    {t("واریز", "Deposit")}
                  </button>
                  <button onClick={() => go(9)}>
                    <ArrowUpRight />
                    {t("برداشت", "Withdraw")}
                  </button>
                  <button onClick={() => go(3)}>
                    <ArrowLeftRight />
                    {t("تبدیل", "Convert")}
                  </button>
                </div>
              </div>
              <div className="trend">
                <div className="between">
                  <b>{t("روند دارایی", "Portfolio trend")}</b>
                  <div className="tabs" dir="ltr">
                    {["24H", "7D", "1M", "1Y"].map((p, i) => (
                      <button
                        key={p}
                        className={range === i ? "on" : ""}
                        onClick={() => period(i)}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </div>
                {hidden ? (
                  <div className="graph">••••••</div>
                ) : (
                  <Line large seed={range * 12 + 3} />
                )}
                <div dir="ltr" className="between small">
                  <span>
                    {
                      [
                        t("۲۴ ساعت قبل", "24 hours ago"),
                        t("۷ روز قبل", "7 days ago"),
                        t("یک ماه قبل", "1 month ago"),
                        t("یک سال قبل", "1 year ago"),
                      ][range]
                    }
                  </span>
                  {t("اکنون", "Now")}
                </div>
              </div>
            </section>
          )}
          {page <= 4 && (
            <NetworkPicker selected={network} onSelect={chooseNetwork} t={t} />
          )}
          <div className={home ? "split" : page === 3 ? "conversion" : ""}>
            {(home || wallet || page === 1) && (
              <section className="card markets">
                <h2>
                  {wallet
                    ? t("موجودی‌ها", "Balances")
                    : t("بازار رمزارزها", "Crypto markets")}
                  {home && (
                    <button className="link" onClick={() => go(1)}>
                      {t("همه بازارها", "All markets")}
                      {en ? <ChevronRight /> : <ChevronLeft />}
                    </button>
                  )}
                </h2>
                <div className="between filters">
                  {wallet ? (
                    <label className="row">
                      <input
                        type="checkbox"
                        checked={zero}
                        onChange={() => toggle(!zero)}
                      />
                      {t("مخفی کردن موجودی صفر", "Hide zero balances")}
                    </label>
                  ) : (
                    <div className="tabs">
                      {[
                        t("همه", "All"),
                        t("منتخب‌ها", "Favorites"),
                        t("پرسودترین", "Top gainers"),
                      ].map((s, i) => (
                        <button
                          key={s}
                          onClick={() => tab(i)}
                          className={filter === i ? "on" : ""}
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="search">
                    <Search size={17} />
                    <input
                      placeholder={t("جستجوی ارز", "Search")}
                      value={query}
                      onChange={(e) => search(e.target.value)}
                    />
                  </div>
                </div>
                {wallet && (
                  <p className="fiat-balance">
                    {t("موجودی تومان", "Toman balance")}{" "}
                    <bdi>{hidden ? "••••" : fmt(total("TMN"))} TMN</bdi> ·{" "}
                    {t("رزرو", "Reserved")}{" "}
                    {hidden ? "••••" : fmt(reserved(book, "TMN"))}
                  </p>
                )}
                {wallet ? (
                  <AssetCards prices={feed.value}
                    list={list}
                    book={book}
                    hidden={hidden}
                    fiat={fiat}
                    t={t}
                    trade={tradeAsset}
                    deposit={deposit}
                  />
                ) : (
                  <>
                    <div className="market head">
                      <span>{t("نام ارز", "Asset")}</span>
                      <button onClick={() => currency(!fiat)}>
                        {t("قیمت", "Price") + " (" + money + ")"}{" "}
                        <ArrowLeftRight size={14} />
                      </button>
                      <span>{t("تغییر ۲۴س", "24h change")}</span>
                      <span>{t("روند هفتگی", "7d trend")}</span>
                      <span />
                    </div>
                    {list.slice(0, home ? 6 : undefined).map((a) => (
                      <div key={a.id} className="market">
                        <div className="row">
                          <button
                            aria-label={"Star " + a.id}
                            onClick={() =>
                              star(
                                favorites.includes(a.id)
                                  ? favorites.filter((x) => x !== a.id)
                                  : [...favorites, a.id],
                              )
                            }
                          >
                            <Star
                              size={16}
                              className={favorites.includes(a.id) ? "gold" : ""}
                            />
                          </button>
                          <img src={a.icon} alt="" />
                          <button
                            className="coin"
                            onClick={() => tradeAsset(a.id)}
                          >
                            {t(a.fa, a.en)}
                            <small>{a.id}</small>
                          </button>
                        </div>
                        <b dir="ltr">
                          {!fiat && a.id === "USDT"
                            ? "1"
                            : feed.value?.[a.id + (fiat ? "TMN" : "USDT")]
                              ? fmt(
                                  units(
                                    feed.value[a.id + (fiat ? "TMN" : "USDT")]
                                      .last,
                                  ),
                                )
                              : "—"}
                        </b>
                        <b dir="ltr" className={a.change < 0 ? "down" : "up"}>
                          {a.change > 0 ? "+" : ""}
                          {a.change}%
                        </b>
                        <Line
                          seed={assets.indexOf(a) + 2}
                          down={a.change < 0}
                        />
                        <button
                          className="link"
                          onClick={() => tradeAsset(a.id)}
                        >
                          {t("معامله", "Trade")}
                        </button>
                      </div>
                    ))}
                  </>
                )}
                {!list.length && (
                  <p>{t("ارزی پیدا نشد", "No matching assets")}</p>
                )}
              </section>
            )}
            {[0, 2, 3].includes(page) && (
              <Trade
                key={
                  page + "-" + network + "-" + symbol + "-" + book.orders.length
                }
                network={network}
                feed={feed}
                trades={trades}
                tradable={tradable}
                t={t}
                symbol={symbol}
                choose={choose}
                book={book}
                full={page === 2}
                dark={dark}
                quote={quote}
                setQuote={settle}
                review={(o) => {
                  review(o);
                  open("review");
                }}
              />
            )}
          </div>
          {[2, 5].includes(page) && (
            <section className="card">
              <h2>{names[5]}</h2>
              {!book.orders.length && (
                <p>{t("هنوز سفارشی ثبت نکرده‌اید.", "No orders yet.")}</p>
              )}
              {book.orders.map((o) => (
                <div className="order between" key={o.id}>
                  <b className={o.buy ? "up" : "down"}>
                    {o.buy ? t("خرید", "Buy") : t("فروش", "Sell")}
                  </b>
                  <bdi>
                    {fmt(o.qty)} {o.asset} × {fmt(o.price)} {o.quote}
                  </bdi>
                  {o.network && <small>{networks[o.network]}</small>}
                  <span>
                    {o.status === "filled"
                      ? t("انجام شد", "Filled")
                      : o.status === "cancelled"
                        ? t("لغو شد", "Cancelled")
                        : t("باز", "Open")}
                  </span>
                  {o.status === "open" && (
                    <button
                      className="link"
                      onClick={() => {
                        update(cancel(book, o.id));
                        log(t("سفارش لغو شد", "Order cancelled"));
                      }}
                    >
                      {t("لغو", "Cancel")}
                    </button>
                  )}
                </div>
              ))}
            </section>
          )}
          {page === 6 && (
            <section className="card">
              <h2>
                {names[6]}
                <Gift />
              </h2>
              <p>
                {t(
                  "کد دعوت آزمایشی · بدون پاداش واقعی",
                  "Demo referral code · no real rewards",
                )}
              </p>
              <button
                className="primary"
                onClick={async () => {
                  await navigator.clipboard.writeText("DEMO-100248");
                  message(t("کپی شد", "Copied"));
                }}
              >
                DEMO-100248 · {t("کپی", "Copy")}
              </button>
            </section>
          )}
          <footer>
            {t(
              "پیش‌نمایش صرافی · قیمت‌ها و معاملات آزمایشی‌اند و با بارگذاری مجدد بازنشانی می‌شوند.",
              "Exchange preview · Simulated data and trades reset on reload.",
            )}
          </footer>
        </article>
      </main>
      {page === 2 && (
        <PriceTicker
          prices={feed.value}
          items={tradable}
          quote={quote}
          t={t}
          choose={choose}
        />
      )}
      {modal && (
        <Actions
          action={modal}
          close={() => open(undefined)}
          order={pending}
          t={t}
          alerts={[
            ...alerts,
            t("به محیط آزمایشی وال‌ول خوش آمدید", "Welcome to the Walwel demo"),
          ]}
          mfa={mfa}
          enable={() => enable(true)}
          approve={(s) => {
            if (modal === "review" && pending) update(submit(book, pending));
            log(s);
            open(undefined);
          }}
        />
      )}
      {toast && (
        <div role="status" className="toast">
          {toast}
        </div>
      )}
      </div>
    </div>
  );
}
