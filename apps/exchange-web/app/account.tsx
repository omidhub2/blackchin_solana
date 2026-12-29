import { useState } from "react";
import {
  BadgeCheck,
  Check,
  ChevronRight,
  Fingerprint,
  Laptop,
  LockKeyhole,
  Mail,
  ShieldCheck,
  Smartphone,
  UserRound,
} from "lucide-react";
import type { Translate } from "./trade";

export type AccountState = {
  displayName: string;
  verification: "unverified" | "review";
  antiPhishing: boolean;
  otherSession: boolean;
  addressSaved: boolean;
};
export const initialAccount: AccountState = {
  displayName: "Omidhub",
  verification: "unverified",
  antiPhishing: false,
  otherSession: true,
  addressSaved: false,
};

export function Account({
  t,
  security,
  account,
  update,
  mfa,
  enableMfa,
  notice,
}: {
  t: Translate;
  security: boolean;
  account: AccountState;
  update: (value: AccountState) => void;
  mfa: boolean;
  enableMfa: () => void;
  notice: (text: string) => void;
}) {
  const [tab, setTab] = useState("details");
  const [step, setStep] = useState(0);
  const [code, setCode] = useState("");
  const [confirmed, confirm] = useState(false);
  const [document, setDocument] = useState("");
  const [fileError, setFileError] = useState("");
  const [name, setName] = useState(account.displayName);
  const [setting, setSetting] = useState("");
  function perform() {
    if (code !== "DEMO") return;
    if (setting === "phishing")
      update({ ...account, antiPhishing: !account.antiPhishing });
    if (setting === "sessions") update({ ...account, otherSession: false });
    if (setting === "address")
      update({ ...account, addressSaved: !account.addressSaved });
    notice(t("تغییر آزمایشی ثبت شد.", "Demo change saved."));
    setCode("");
    setSetting("");
  }
  const actionLabels: Record<string, string> = {
    password: t("تغییر رمز عبور آزمایشی", "Simulate password change"),
    phishing: t("تنظیم آنتی‌فیشینگ", "Anti-phishing setting"),
    sessions: t("پایان نشست نمونه", "End sample session"),
    address: t("دفتر آدرس نمونه", "Sample address book"),
  };
  return (
    <>
      <section className="card account-banner">
        <span className="account-avatar">
          <UserRound size={30} />
        </span>
        <div>
          <h2>{account.displayName}</h2>
          <small>ID 100248 · {t("حساب آزمایشی", "Demo account")}</small>
        </div>
        <span className="verification-status">
          <BadgeCheck size={17} />
          {account.verification === "review"
            ? t("در انتظار بررسی آزمایشی", "Simulated review pending")
            : t("احراز هویت نشده", "Not verified")}
        </span>
      </section>
      {!security && (
        <div className="tabs account-tabs">
          <button
            className={tab === "details" ? "on" : ""}
            onClick={() => setTab("details")}
          >
            {t("اطلاعات پروفایل", "Profile details")}
          </button>
          <button
            className={tab === "kyc" ? "on" : ""}
            onClick={() => setTab("kyc")}
          >
            {t("احراز هویت", "Verification")}
          </button>
        </div>
      )}
      {!security && tab === "details" && (
        <div className="account-grid">
          <form
            className="card account-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              update({ ...account, displayName: name.trim() });
              notice(t("پروفایل ذخیره شد.", "Profile saved."));
            }}
          >
            <h2>{t("اطلاعات شخصی", "Personal details")}</h2>
            <label>
              {t("نام نمایشی", "Display name")}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={60}
              />
            </label>
            <label>
              {t("ایمیل نمونه", "Sample email")}
              <input value="demo@example.com" readOnly dir="ltr" />
            </label>
            <label>
              {t("شماره همراه نمونه", "Sample mobile")}
              <input value="09•• ••• 4821" readOnly dir="ltr" />
            </label>
            <button className="primary" type="submit">
              {t("ذخیره تغییرات", "Save changes")}
            </button>
          </form>
          <section className="card account-side">
            <Fingerprint size={32} />
            <h2>{t("تکمیل حساب کاربری", "Complete your account")}</h2>
            <p>
              {t(
                "مراحل احراز هویت را با اطلاعات نمونه تجربه کنید.",
                "Explore verification using sample details.",
              )}
            </p>
            <button className="primary" onClick={() => setTab("kyc")}>
              {t("احراز هویت", "Verification")}
              <ChevronRight size={17} />
            </button>
            <button
              className="link"
              onClick={() => {
                location.hash = "security";
              }}
            >
              {t("تنظیمات امنیت", "Security settings")}
            </button>
          </section>
        </div>
      )}
      {!security && tab === "kyc" && (
        <section className="card account-form">
          <h2>{t("احراز هویت حساب", "Account verification")}</h2>
          <p>
            {t(
              "در این پیش‌نمایش فقط از اطلاعات و مدارک ساختگی استفاده کنید.",
              "Use fictional details and sample documents in this preview.",
            )}
          </p>
          {account.verification === "review" ? (
            <div className="verification-complete">
              <BadgeCheck size={48} />
              <h3>
                {t("درخواست آزمایشی ثبت شد", "Demo verification submitted")}
              </h3>
              <p>
                {t(
                  "وضعیت درخواست در پروفایل نمایش داده می‌شود.",
                  "Your profile now displays the pending review status.",
                )}
              </p>
            </div>
          ) : (
            <>
              <ol className="verification-steps">
                {[
                  t("اطلاعات هویتی", "Identity"),
                  t("مدرک نمونه", "Sample document"),
                  t("بازبینی", "Review"),
                ].map((label, i) => (
                  <li key={i} aria-current={step === i ? "step" : undefined}>
                    <span>{step > i ? <Check size={15} /> : i + 1}</span>
                    {label}
                  </li>
                ))}
              </ol>
              {step === 0 && (
                <>
                  <div className="account-fields">
                    <label>
                      {t("نام نمونه", "Sample name")}
                      <input value="کاربر آزمایشی / Demo user" readOnly />
                    </label>
                    <label>
                      {t("شناسه هویتی نمونه", "Sample identity ID")}
                      <input value="DEMO-ID-100248" readOnly dir="ltr" />
                    </label>
                  </div>
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => confirm(e.target.checked)}
                    />
                    {t(
                      "اطلاعات نمونه را بررسی کردم.",
                      "I reviewed the sample details.",
                    )}
                  </label>
                </>
              )}
              {step === 1 && (
                <label className="document-drop">
                  {t(
                    "انتخاب مدرک ساختگی برای پیش‌نمایش",
                    "Select a fictional document for preview",
                  )}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,application/pdf"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      setDocument("");
                      setFileError("");
                      if (!file) return;
                      if (
                        ![
                          "image/png",
                          "image/jpeg",
                          "application/pdf",
                        ].includes(file.type) ||
                        file.size > 5 * 1024 * 1024
                      ) {
                        setFileError(
                          t(
                            "فایل PNG، JPEG یا PDF با حجم حداکثر ۵ مگابایت انتخاب کنید.",
                            "Choose PNG, JPEG or PDF up to 5 MB.",
                          ),
                        );
                        e.target.value = "";
                        return;
                      }
                      setDocument(file.name);
                    }}
                  />
                  <small>{document || "PNG / JPEG / PDF · 5 MB"}</small>
                  {fileError && (
                    <span role="alert" className="down">
                      {fileError}
                    </span>
                  )}
                </label>
              )}
              {step === 2 && (
                <dl className="account-summary">
                  <div>
                    <dt>{t("شناسه", "Identity")}</dt>
                    <dd>DEMO-ID-100248</dd>
                  </div>
                  <div>
                    <dt>{t("مدرک", "Document")}</dt>
                    <dd>{document}</dd>
                  </div>
                  <div>
                    <dt>{t("وضعیت پس از ثبت", "After submission")}</dt>
                    <dd>
                      {t("در انتظار بررسی آزمایشی", "Simulated review pending")}
                    </dd>
                  </div>
                </dl>
              )}
              <div className="row">
                {step > 0 && (
                  <button
                    className="secondary"
                    onClick={() => setStep(step - 1)}
                  >
                    {t("بازگشت", "Back")}
                  </button>
                )}
                <button
                  className="primary"
                  disabled={step === 0 ? !confirmed : !document}
                  onClick={() => {
                    if (step < 2) setStep(step + 1);
                    else update({ ...account, verification: "review" });
                  }}
                >
                  {step === 2
                    ? t("ثبت درخواست آزمایشی", "Submit demo verification")
                    : t("ادامه", "Continue")}
                </button>
              </div>
            </>
          )}
        </section>
      )}
      {security && (
        <>
          <section className="card security-card">
            <div className="security-row">
              <span className="security-icon">
                <ShieldCheck />
              </span>
              <div>
                <h3>{t("تأیید دومرحله‌ای", "Two-factor authentication")}</h3>
                <p>
                  {mfa
                    ? t(
                        "تأیید دومرحله‌ای آزمایشی فعال است.",
                        "Simulated MFA is enabled.",
                      )
                    : t(
                        "تأیید دومرحله‌ای را برای عملیات حساب فعال کنید.",
                        "Enable MFA for account actions.",
                      )}
                </p>
              </div>
              <button className="secondary" onClick={enableMfa}>
                {mfa ? t("مشاهده", "View") : t("فعال‌سازی", "Enable")}
              </button>
            </div>
          </section>
          <section className="card security-card">
            <h2>{t("تنظیمات امنیتی", "Security settings")}</h2>
            {[
              {
                id: "password",
                icon: LockKeyhole,
                title: t("رمز عبور", "Password"),
                caption: t(
                  "تغییر رمز در محیط آزمایشی",
                  "Simulate updating your password",
                ),
              },
              {
                id: "phishing",
                icon: Mail,
                title: t("آنتی‌فیشینگ", "Anti-phishing"),
                caption: account.antiPhishing
                  ? "WALWEL-DEMO"
                  : t(
                      "عبارت امنیتی نمونه برای ایمیل‌ها",
                      "Sample security phrase for email",
                    ),
              },
              {
                id: "address",
                icon: UserRound,
                title: t("دفتر آدرس", "Address book"),
                caption: account.addressSaved
                  ? "DEMO-RECIPIENT"
                  : t("گیرنده‌های ذخیره‌شدهٔ نمونه", "Sample saved recipients"),
              },
            ].map(({ id, icon: Icon, title, caption }) => (
              <div className="security-row" key={id}>
                <span className="security-icon">
                  <Icon />
                </span>
                <div>
                  <h3>{title}</h3>
                  <p>{caption}</p>
                </div>
                <button
                  className="secondary"
                  onClick={() => {
                    setSetting(id);
                    setCode("");
                  }}
                >
                  {t("مدیریت", "Manage")}
                </button>
              </div>
            ))}
            {setting && (
              <form
                className="security-editor account-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  perform();
                }}
              >
                <h3>{actionLabels[setting]}</h3>
                <p>{t("فقط عبارت DEMO را وارد کنید.", "Enter DEMO only.")}</p>
                <label>
                  {t("تأیید آزمایشی", "Demo confirmation")}
                  <input
                    aria-label="Security confirmation"
                    value={code}
                    maxLength={4}
                    dir="ltr"
                    onChange={(e) =>
                      setCode(
                        e.target.value.replace(/[^a-z]/gi, "").toUpperCase(),
                      )
                    }
                  />
                </label>
                <div className="row">
                  <button className="primary" disabled={code !== "DEMO"}>
                    {t("تأیید", "Confirm")}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setSetting("")}
                  >
                    {t("انصراف", "Cancel")}
                  </button>
                </div>
              </form>
            )}
          </section>
          <section className="card">
            <h2>
              {t("نشست‌ها و ورودهای نمونه", "Sample sessions and logins")}
            </h2>
            <div className="session-row">
              <Laptop />
              <div>
                <strong>{t("مرورگر فعلی", "Current browser")}</strong>
                <small>{t("نشست جاری آزمایشی", "Current demo session")}</small>
              </div>
              <span className="demo">{t("فعلی", "Current")}</span>
            </div>
            {account.otherSession && (
              <div className="session-row">
                <Smartphone />
                <div>
                  <strong>{t("موبایل نمونه", "Sample mobile")}</strong>
                  <small>
                    {t("نشست نمونهٔ قبلی", "Previous sample session")}
                  </small>
                </div>
                <button
                  className="link"
                  onClick={() => {
                    setSetting("sessions");
                    setCode("");
                  }}
                >
                  {t("پایان نشست", "End session")}
                </button>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
