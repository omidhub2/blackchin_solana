import { useState } from "react";
import {
  ArrowLeft,
  LifeBuoy,
  MessageSquare,
  Plus,
  Search,
  Send,
  Ticket,
  X,
} from "lucide-react";
import type { Translate } from "./trade";

type Message = { id: string; text: string; file?: string; at: number };
export type SupportTicket = {
  id: string;
  subject: string;
  department: string;
  priority: string;
  status: "open" | "closed";
  messages: Message[];
  created: number;
};
export function Tickets({
  t,
  tickets,
  update,
}: {
  t: Translate;
  tickets: SupportTicket[];
  update: (tickets: SupportTicket[]) => void;
}) {
  const [creating, create] = useState(false),
    [selected, select] = useState("");
  const [query, search] = useState(""),
    [filter, setFilter] = useState("all");
  const [subject, setSubject] = useState(""),
    [department, setDepartment] = useState("wallet"),
    [priority, setPriority] = useState("normal");
  const [text, setText] = useState(""),
    [attachment, setAttachment] = useState(""),
    [error, setError] = useState("");
  const current = tickets.find((ticket) => ticket.id === selected);
  const statuses = { open: t("باز", "Open"), closed: t("بسته", "Closed") };
  const departments: Record<string, string> = {
    wallet: t("کیف پول و انتقال", "Wallet and transfers"),
    trading: t("معاملات", "Trading"),
    identity: t("احراز هویت", "Verification"),
    bank: t("امور بانکی", "Banking"),
    other: t("سایر", "Other"),
  };
  function reset() {
    setText("");
    setAttachment("");
    setError("");
  }
  function message(): Message {
    return {
      id: crypto.randomUUID(),
      text: text.trim(),
      file: attachment || undefined,
      at: Date.now(),
    };
  }
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || (creating && !subject.trim())) return;
    if (creating) {
      const ticket: SupportTicket = {
        id: crypto.randomUUID(),
        subject: subject.trim(),
        department,
        priority,
        status: "open",
        messages: [message()],
        created: Date.now(),
      };
      update([ticket, ...tickets]);
      select(ticket.id);
      create(false);
      setSubject("");
    } else if (current?.status === "open") {
      update(
        tickets.map((ticket) =>
          ticket.id === current.id
            ? { ...ticket, messages: [...ticket.messages, message()] }
            : ticket,
        ),
      );
    }
    reset();
  }
  const composer = (
    <>
      <label>
        {t("متن پیام", "Message")}
        <textarea
          required
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={4000}
          rows={5}
        />
      </label>
      <label className="ticket-attachment">
        {t("پیوست نمونه", "Sample attachment")}
        <input
          type="file"
          accept="image/png,image/jpeg,application/pdf"
          onChange={(e) => {
            const file = e.target.files?.[0];
            setAttachment("");
            setError("");
            if (!file) return;
            if (
              file.size > 5 * 1024 * 1024 ||
              !["image/png", "image/jpeg", "application/pdf"].includes(
                file.type,
              )
            ) {
              setError(
                t(
                  "فایل PNG، JPEG یا PDF با حجم حداکثر ۵ مگابایت انتخاب کنید.",
                  "Choose PNG, JPEG or PDF up to 5 MB.",
                ),
              );
              e.target.value = "";
              return;
            }
            setAttachment(file.name);
          }}
        />
        {attachment && (
          <span>
            {attachment}{" "}
            <button
              type="button"
              onClick={() => setAttachment("")}
              aria-label="Remove attachment"
            >
              <X size={15} />
            </button>
          </span>
        )}
      </label>
      {error && (
        <p role="alert" className="down">
          {error}
        </p>
      )}
      <button
        className="primary"
        disabled={!text.trim() || (creating && !subject.trim())}
      >
        <Send size={17} />
        {creating
          ? t("ثبت تیکت آزمایشی", "Create demo ticket")
          : t("ارسال پیام", "Send message")}
      </button>
    </>
  );
  return (
    <>
      <section className="card ticket-banner">
        <span className="security-icon">
          <LifeBuoy size={26} />
        </span>
        <div>
          <h2>{t("مرکز پشتیبانی", "Support center")}</h2>
          <p>
            {t(
              "درخواست‌های خود را ثبت و گفتگو را پیگیری کنید.",
              "Create a request and follow the conversation.",
            )}
          </p>
        </div>
        <button
          className="primary"
          onClick={() => {
            create(true);
            select("");
            reset();
          }}
        >
          <Plus size={18} />
          {t("تیکت جدید", "New ticket")}
        </button>
      </section>
      <p className="small">
        {t(
          "پیام‌ها و پیوست‌ها در این پیش‌نمایش آزمایشی‌اند و با بارگذاری مجدد بازنشانی می‌شوند.",
          "Messages and attachments in this preview are simulated and reset on reload.",
        )}
      </p>
      {creating ? (
        <form className="card account-form" onSubmit={submit}>
          <div className="between">
            <h2>{t("درخواست جدید", "New request")}</h2>
            <button
              className="link"
              type="button"
              onClick={() => {
                create(false);
                reset();
              }}
            >
              {t("بازگشت", "Back")}
            </button>
          </div>
          <label>
            {t("موضوع", "Subject")}
            <input
              required
              maxLength={120}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
          </label>
          <div className="account-fields">
            <label>
              {t("دپارتمان", "Department")}
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
              >
                {Object.entries(departments).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("اولویت", "Priority")}
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                <option value="normal">{t("عادی", "Normal")}</option>
                <option value="high">{t("بالا", "High")}</option>
              </select>
            </label>
          </div>
          {composer}
        </form>
      ) : current ? (
        <section className="card ticket-conversation">
          <div className="between">
            <h2>{current.subject}</h2>
            <button
              className="link"
              onClick={() => {
                select("");
                reset();
              }}
            >
              <ArrowLeft size={17} />
              {t("فهرست تیکت‌ها", "Ticket list")}
            </button>
          </div>
          <div className="between small">
            <bdi>#{current.id.slice(0, 8)}</bdi>
            <span>
              {departments[current.department]} ·{" "}
              {current.priority === "high"
                ? t("اولویت بالا", "High priority")
                : t("اولویت عادی", "Normal priority")}{" "}
              · {statuses[current.status]}
            </span>
          </div>
          <div className="ticket-messages">
            {current.messages.map((msg) => (
              <article key={msg.id} className="ticket-message">
                <strong>{t("شما", "You")}</strong>
                <p>{msg.text}</p>
                {msg.file && (
                  <small>
                    {t("پیوست نمونه", "Sample attachment")} · {msg.file}
                  </small>
                )}
                <time dateTime={new Date(msg.at).toISOString()}>
                  {new Date(msg.at).toLocaleTimeString(t("fa-IR", "en-US"), {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
              </article>
            ))}
          </div>
          {current.status === "open" && (
            <form className="account-form" onSubmit={submit}>
              {composer}
            </form>
          )}
          <button
            className="secondary"
            onClick={() => {
              update(
                tickets.map((ticket) =>
                  ticket.id === current.id
                    ? {
                        ...ticket,
                        status: ticket.status === "open" ? "closed" : "open",
                      }
                    : ticket,
                ),
              );
              reset();
            }}
          >
            {current.status === "open"
              ? t("بستن تیکت", "Close ticket")
              : t("بازگشایی تیکت", "Reopen ticket")}
          </button>
        </section>
      ) : (
        <section className="card">
          <div className="ticket-filters">
            <div className="tabs">
              {["all", "open", "closed"].map((id) => (
                <button
                  key={id}
                  className={filter === id ? "on" : ""}
                  onClick={() => setFilter(id)}
                >
                  {id === "all"
                    ? t("همه", "All")
                    : statuses[id as "open" | "closed"]}{" "}
                  <span>
                    {
                      tickets.filter(
                        (ticket) => id === "all" || ticket.status === id,
                      ).length
                    }
                  </span>
                </button>
              ))}
            </div>
            <label className="search">
              <Search size={16} />
              <input
                aria-label="Search tickets"
                placeholder={t("جستجوی تیکت", "Search tickets")}
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
          </div>
          <ul className="ticket-list">
            {tickets
              .filter(
                (ticket) =>
                  (filter === "all" || ticket.status === filter) &&
                  (ticket.subject + " " + ticket.id)
                    .toLowerCase()
                    .includes(query.trim().toLowerCase()),
              )
              .map((ticket) => (
                <li key={ticket.id}>
                  <button
                    onClick={() => {
                      select(ticket.id);
                      reset();
                    }}
                  >
                    <span className="security-icon">
                      <MessageSquare size={20} />
                    </span>
                    <span>
                      <strong>{ticket.subject}</strong>
                      <small>
                        #{ticket.id.slice(0, 8)} ·{" "}
                        {departments[ticket.department]}
                      </small>
                    </span>
                    <span className="demo">{statuses[ticket.status]}</span>
                  </button>
                </li>
              ))}
          </ul>
          {!tickets.filter(
            (ticket) =>
              (filter === "all" || ticket.status === filter) &&
              (ticket.subject + " " + ticket.id)
                .toLowerCase()
                .includes(query.trim().toLowerCase()),
          ).length && (
            <div className="account-empty">
              <Ticket size={34} />
              <h3>{t("تیکتی در این فهرست نیست", "No tickets here")}</h3>
            </div>
          )}
        </section>
      )}
    </>
  );
}
