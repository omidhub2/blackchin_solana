"use client";
import { useEffect } from "react";
import { startNetworkAnimation } from "./network-animation";

/** Small progressive-enhancement island; section markup remains server rendered. */
export function SiteInteractions() {
  useEffect(() => {
    const controller = new AbortController(),
      { signal } = controller;
    const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
      document.querySelector<T>(selector)!;
    const $$ = <T extends HTMLElement = HTMLElement>(selector: string) =>
      Array.from(document.querySelectorAll<T>(selector));
    const listen = (
      target: EventTarget,
      name: string,
      handler: EventListener,
    ) => target.addEventListener(name, handler, { signal });
    const nav = $("#navLinks"),
      menu = $("#menuToggle"),
      support = $<HTMLDialogElement>("#headerSupportDialog");
    const auth = $<HTMLDialogElement>("#walwelAuthDialog"),
      toast = $("#toast");
    let timer: ReturnType<typeof setTimeout>,
      trigger: HTMLElement | null = null,
      overflow = document.body.style.overflow;
    const showToast = (message: string) => {
      toast.textContent = message;
      toast.classList.add("show");
      clearTimeout(timer);
      timer = setTimeout(() => toast.classList.remove("show"), 2800);
    };
    const setMenu = (open: boolean) => {
      nav.classList.toggle("open", open);
      menu.setAttribute("aria-expanded", String(open));
      menu.setAttribute("aria-label", open ? "بستن منو" : "باز کردن منو");
    };
    const syncTheme = () => {
      const light = document.documentElement.dataset.theme === "light",
        button = $(".header-theme");
      const label = light ? "فعال کردن تم تیره" : "فعال کردن تم روشن";
      button.setAttribute("aria-label", label);
      button.title = label;
      button.setAttribute("aria-pressed", String(light));
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute("content", light ? "#f3f7f5" : "#090d0c");
    };
    syncTheme();
    let mode: "login" | "register" | "recovery" = "login";
    const form = auth.querySelector("form")!,
      email = $<HTMLInputElement>("#waEmail"),
      password = $<HTMLInputElement>("#waPassword"),
      confirm = $<HTMLInputElement>("#waPasswordConfirm"),
      terms = $<HTMLInputElement>("#waTerms");
    const status = $(".wa-form-status");
    let authBusy=false,csrf="",activationCode="";
    const exchangeUrl=process.env.NEXT_PUBLIC_EXCHANGE_URL||"http://localhost:3110/";
    async function authRequest(path:string,body:unknown){
      const res=await fetch("/api/exchange"+path,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:JSON.stringify(body)});
      let data;try{data=await res.json()}catch{throw Error("سرویس حساب کاربری در دسترس نیست.")}
      if(!res.ok){const messages:Record<string,string>={WEAK_PASSWORD:"رمز عبور باید بین ۱۲ و ۲۵۶ کاراکتر باشد.",MFA_REQUIRED:"Authenticator این حساب فعال است؛ کد شش‌رقمی آن را وارد کنید.",INVALID_MFA:"کد Authenticator معتبر نیست.",INVALID_LOGIN:"ایمیل یا رمز عبور صحیح نیست.",REGISTRATION_FAILED:"ساخت حساب انجام نشد. اگر قبلاً ثبت‌نام کرده‌اید وارد شوید.",RATE_LIMITED:"تعداد تلاش‌ها زیاد است؛ کمی بعد دوباره امتحان کنید."};throw Error(messages[data.error]||data.message||"درخواست انجام نشد.")}
      if(data.csrf)csrf=data.csrf;
      return data;
    }
    listen($("[data-backup-confirm]"),"click",async()=>{
      if(authBusy||!activationCode)return;authBusy=true;
      try{await authRequest("/auth/activate",{activationCode,backupConfirmed:true});$("[data-recovery-words]").textContent="";activationCode="";window.location.assign(exchangeUrl)}
      catch(e){status.textContent=e instanceof Error?e.message:"خطا در فعال‌سازی";status.hidden=false}
      finally{authBusy=false}
    });
    function clearErrors() {
      $$(".wa-error").forEach((el) => {
        el.textContent = "";
      });
      form
        .querySelectorAll("[aria-invalid]")
        .forEach((el) => el.removeAttribute("aria-invalid"));
      status.hidden = true;
      status.textContent = "";
    }
    function clearPasswords() {
      password.value = "";
      confirm.value = "";
      $$("[data-password-toggle]").forEach((button) => {
        $<HTMLInputElement>("#" + button.dataset.passwordToggle).type =
          "password";
        button.setAttribute("aria-pressed", "false");
      });
    }
    function select(next: typeof mode) {
      mode = next;
      clearErrors();
      clearPasswords();
      const register = mode === "register",
        recovery = mode === "recovery";
      $$("[data-auth-tab]").forEach((tab) => {
        const active =
          tab.dataset.authTab === (register ? "register" : "login");
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
        if (active) $("#waAuthPanel").setAttribute("aria-labelledby", tab.id);
      });
      const title = $("#walwelAuthTitle");
      title.replaceChildren();
      if (recovery) title.textContent = "بازیابی رمز عبور";
      else {
        title.append(register ? "به خانوادهٔ " : "به ");
        const brand = document.createElement("span");
        brand.textContent = "وال‌ول";
        title.append(brand, register ? " بپیوندید" : " خوش آمدید!");
      }
      $("#walwelAuthDescription").textContent = recovery
        ? "ایمیل حساب خود را وارد کنید."
        : register
          ? "شروعی ساده برای خرید و فروش ارزهای دیجیتال."
          : "وارد حساب خود شوید؛ همراه شما در هر قدم.";
      $("[data-auth-action]").textContent = recovery
        ? "بازیابی رمز عبور"
        : register
          ? "ساخت حساب کاربری"
          : "ورود";
      $$("[data-register-only]").forEach((el) => {
        el.hidden = !register;
      });
      const name=$<HTMLInputElement>("#waName");name.disabled=!register;name.required=register;
      $("[data-login-mfa]").hidden=register||recovery;
      confirm.disabled = !register;
      confirm.required = register;
      terms.disabled = !register;
      terms.checked = false;
      $("[data-password-field]").hidden = recovery;
      password.disabled = recovery;
      password.required = !recovery;
      password.minLength=register?12:1;
      password.autocomplete = register ? "new-password" : "current-password";
      $("[data-auth-recovery]").hidden = register || recovery;
      $("[data-auth-back]").hidden = !recovery;
      $(".wa-switch").hidden = recovery;
      $("[data-switch-copy]").textContent = register
        ? "حساب کاربری دارید؟"
        : "حساب کاربری ندارید؟";
      $("[data-auth-switch]").textContent = register
        ? "ورود به حساب"
        : "ثبت‌نام در وال‌ول";
    }
    function openAuth(next: typeof mode, from: HTMLElement) {
      trigger = from;
      select(next);
      overflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      auth.showModal();
      email.focus();
    }
    function openSupport() {
      if (auth.open) auth.close();
      support.showModal();
    }
    listen(document, "click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest("#menuToggle"))
        setMenu(!nav.classList.contains("open"));
      else if (!target.closest(".header") || target.closest("#navLinks a"))
        setMenu(false);
      if (target.closest(".header-theme")) {
        const next =
          document.documentElement.dataset.theme === "light" ? "dark" : "light";
        document.documentElement.dataset.theme = next;
        try {
          localStorage.setItem("walwel-theme", next);
        } catch {}
        syncTheme();
      }
      const authButton = target.closest<HTMLElement>(
        ".header-login,.header-register",
      );
      if (
        authButton?.dataset.authDialog === "true" &&
        !(event as MouseEvent).ctrlKey &&
        !(event as MouseEvent).metaKey &&
        !(event as MouseEvent).shiftKey &&
        !(event as MouseEvent).altKey
      ) {
        event.preventDefault();
        openAuth(
          authButton.matches(".header-register") ? "register" : "login",
          authButton,
        );
      }
      const tab = target.closest<HTMLElement>("[data-auth-tab]");
      if (tab) select(tab.dataset.authTab as typeof mode);
      if (target.closest("[data-auth-close]")) auth.close();
      if (target.closest("[data-auth-switch]"))
        select(mode === "register" ? "login" : "register");
      if (target.closest("[data-auth-recovery]")) {
        select("recovery");
        email.focus();
      }
      if (target.closest("[data-auth-back]")) select("login");
      const toggle = target.closest<HTMLElement>("[data-password-toggle]");
      if (toggle) {
        const field = $<HTMLInputElement>("#" + toggle.dataset.passwordToggle),
          visible = field.type === "password";
        field.type = visible ? "text" : "password";
        toggle.setAttribute("aria-pressed", String(visible));
        toggle.setAttribute(
          "aria-label",
          visible ? "پنهان کردن رمز عبور" : "نمایش رمز عبور",
        );
      }
      if (
        target.closest(".header-support,[data-faq-support],[data-auth-support]")
      )
        openSupport();
      if (target.closest("[data-close-header-support],[data-support-contact]"))
        support.close();
      if (target.closest("#searchJump")) {
        $("#market").scrollIntoView({ behavior: "smooth" });
        $("#search").focus({ preventScroll: true });
      }
      if (target.closest(".in-terms"))
        $<HTMLDialogElement>(".in-showcase dialog").showModal();
      if (target.closest(".in-close"))
        $<HTMLDialogElement>(".in-showcase dialog").close();
      if (target.closest("[data-focus-email]"))
        window.location.assign(
          process.env.NEXT_PUBLIC_WALWEL_APP_URL || "https://app.walwel.net/",
        );
      const info = target.closest<HTMLElement>("[data-toast]");
      if (info) showToast(info.dataset.toast || "");
      const poster = target.closest<HTMLElement>(".about-video-poster");
      if (poster) {
        const video = $<HTMLVideoElement>(".about-video-player");
        poster.hidden = true;
        video.hidden = false;
        video.play().catch(() => video.focus());
      }
      if (target instanceof HTMLDialogElement) {
        const bounds = target.getBoundingClientRect(),
          mouse = event as MouseEvent;
        if (
          mouse.clientX < bounds.left ||
          mouse.clientX > bounds.right ||
          mouse.clientY < bounds.top ||
          mouse.clientY > bounds.bottom
        )
          target.close();
      }
    });
    listen(auth, "close", () => {
      clearPasswords();
      email.value = "";
      terms.checked = false;
      clearErrors();
      document.body.style.overflow = overflow;
      trigger?.focus();
    });
    listen(document, "keydown", (event) => {
      const key = event as KeyboardEvent;
      if (key.key === "Escape" && nav.classList.contains("open")) {
        setMenu(false);
        menu.focus();
      }
      const tab =
        key.target instanceof HTMLElement
          ? key.target.closest<HTMLElement>("[data-auth-tab]")
          : null;
      if (tab && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(key.key)) {
        key.preventDefault();
        const tabs = $$("[data-auth-tab]");
        const next =
          key.key === "Home"
            ? tabs[0]
            : key.key === "End"
              ? tabs[1]
              : tabs[1 - tabs.indexOf(tab)];
        select(next.dataset.authTab as typeof mode);
        next.focus();
      }
    });
    listen(form, "submit", async (event) => {
      event.preventDefault();
      if(authBusy||activationCode)return;
      clearErrors();
      let first: HTMLInputElement | null = null;
      const normalized = email.value.trim().toLowerCase();
      const error = (field: HTMLInputElement, id: string, message: string) => {
        field.setAttribute("aria-invalid", "true");
        $("#" + id).textContent = message;
        first ??= field;
      };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized))
        error(email, "waEmailError", "ایمیل معتبر وارد کنید.");
      if(mode==="register"&&(password.value.length<12||password.value.length>256))error(password,"waPasswordError","رمز عبور باید بین ۱۲ و ۲۵۶ کاراکتر باشد.");
      if (mode !== "recovery" && !password.value)
        error(password, "waPasswordError", "رمز عبور را وارد کنید.");
      if (mode === "register" && confirm.value !== password.value)
        error(
          confirm,
          "waConfirmError",
          "تکرار رمز عبور با رمز واردشده یکسان نیست.",
        );
      if (first) {
        (first as HTMLInputElement).focus();
        return;
      }
      if (mode === "register" && !terms.checked) {
        status.textContent = "برای ادامه، قوانین و حریم خصوصی را بپذیرید.";
        status.hidden = false;
        terms.focus();
        return;
      }

      if(mode==="recovery"){status.textContent="برای بازیابی حساب از عبارت بازیابی ذخیره‌شده در ولت استفاده کنید.";status.hidden=false;return}
      const name=$<HTMLInputElement>("#waName").value.trim(),totp=$<HTMLInputElement>("#waTotp").value;
      if(mode==="register"&&!name){status.textContent="نام خود را وارد کنید.";status.hidden=false;return}
      if(mode==="login"&&totp&&!/^[0-9]{6}$/.test(totp)){status.textContent="کد شش‌رقمی Authenticator را وارد کنید.";status.hidden=false;return}
      authBusy=true;const submit=form.querySelector<HTMLButtonElement>('[type=submit]')!;submit.disabled=true;
      try{
        const data=await authRequest("/auth/"+mode,{email:normalized,password:password.value,...(mode==="register"?{name}:{totp})});
        clearPasswords();$<HTMLInputElement>("#waTotp").value="";
        if(data.recoveryPhrase&&data.activationCode){
          activationCode=data.activationCode;
          $("[data-recovery-words]").textContent=data.recoveryPhrase.join(" ");
          $("[data-recovery-kit]").hidden=false;
          submit.hidden=true;
          status.textContent="حساب ذخیره شد. عبارت بازیابی را نگه دارید و سپس Authenticator را فعال کنید.";status.hidden=false;
        }else window.location.assign(exchangeUrl);
      }catch(e){status.textContent=e instanceof Error?e.message:"ثبت درخواست انجام نشد.";status.hidden=false}
      finally{authBusy=false;submit.disabled=false}
    });
    $$("#walwelFaq details").forEach((detail) =>
      listen(detail, "toggle", () => {
        if ((detail as HTMLDetailsElement).open)
          $$("#walwelFaq details").forEach((other) => {
            if (other !== detail) (other as HTMLDetailsElement).open = false;
          });
      }),
    );
    const cleanupAnimation = startNetworkAnimation();
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const faq = $("#walwelFaq"),
      art = faq.querySelector<HTMLElement>(".art");
    const observer = new IntersectionObserver((entries) => {
      art?.style.setProperty(
        "animation-play-state",
        document.hidden || !entries[0].isIntersecting || reduced.matches
          ? "paused"
          : "running",
      );
    });
    observer.observe(faq);
    return () => {
      controller.abort();
      clearTimeout(timer);
      observer.disconnect();
      cleanupAnimation();
      document.body.style.overflow = overflow;
    };
  }, []);
  return null;
}
