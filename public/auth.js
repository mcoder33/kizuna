import { t, getLocale, getDetectedLocale } from "./browser-i18n.js";
// Вход, регистрация, подтверждение почты и второй фактор.
const $ = (selector) => document.querySelector(selector);

const form = $("#auth-form");
const email = $("#auth-email");
const password = $("#auth-password");
const repeat = $("#auth-password-repeat");
const code = $("#auth-code");
const emailCode = $("#auth-email-code");
const error = $("#auth-error");
const notice = $("#auth-notice");
const submit = $("#auth-submit");
const switchMode = $("#auth-switch");
const resendEmail = $("#auth-email-resend");
const changeEmail = $("#auth-email-change");

// Второй фактор спрашивается только после того, как пароль подошёл: спросить
// код раньше значило бы подсказать, что такой адрес существует.
// «Завести учётную запись» с посадочной ведёт сюда же: режим берётся из
// адреса, иначе человек попадал на форму входа и искал, где регистрация.
let mode = new URLSearchParams(location.search).has("join") ? "register" : "login";
let needsCode = false;
let pendingRegistration = null;

function show(element, text) {
  element.textContent = text;
  element.hidden = !text;
}
function clearMessages() {
  show(error, "");
  show(notice, "");
}

function paint() {
  const registering = mode === "register";
  const confirmingEmail = pendingRegistration !== null;
  if (confirmingEmail) {
    $("#auth-title").textContent = t("Подтверждение почты");
    $("#auth-lead").textContent = t("Мы отправили код на {email}.", { email: pendingRegistration.email });
    submit.textContent = t("Подтвердить почту");
  } else if (registering) {
    $("#auth-title").textContent = t("Регистрация");
    $("#auth-lead").textContent = t("Создайте учётную запись и сразу начните пользоваться Кизуной.");
    submit.textContent = t("Зарегистрироваться");
  } else {
    $("#auth-title").textContent = t("Вход");
    $("#auth-lead").textContent = t("Журнал у каждого свой: записи, отчёты и память видит только их автор.");
    submit.textContent = needsCode ? t("Подтвердить") : t("Войти");
  }
  switchMode.textContent = registering ? t("Войти") : t("Зарегистрироваться");
  $("#auth-switch-text").textContent = registering ? t("Уже есть доступ?") : t("Нет учётной записи?");
  $("#auth-email-field").hidden = confirmingEmail;
  $("#auth-password-field").hidden = confirmingEmail;
  $("#auth-repeat-field").hidden = !registering || confirmingEmail;
  $("#auth-code-field").hidden = registering || !needsCode;
  $("#auth-email-code-field").hidden = !confirmingEmail;
  $("#auth-email-actions").hidden = !confirmingEmail;
  $("#auth-switch-row").hidden = confirmingEmail;
  password.autocomplete = registering ? "new-password" : "current-password";
  password.placeholder = registering ? t("не короче 10 знаков") : "";
  if (needsCode && !registering) code.focus();
}

async function send(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept-Language": getLocale() },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, payload };
}

async function runAuth(action) {
  if (submit.disabled) return;
  clearMessages();
  const buttons = [submit, switchMode, resendEmail, changeEmail];
  for (const button of buttons) button.disabled = true;
  try {
    await action();
  } catch {
    show(error, t("Сервер не отвечает."));
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

async function register(details, verificationCode) {
  const detectedLocale = getDetectedLocale();
  const { status, payload } = await send("/api/auth/register", {
    ...details,
    locale: getLocale(),
    ...(detectedLocale ? { detectedLocale } : {}),
    code: verificationCode,
  });
  if (status === 201) return location.replace(destination());
  if (status === 202 && payload.verificationRequired === true) {
    const resent = pendingRegistration !== null;
    pendingRegistration = details;
    emailCode.value = "";
    paint();
    if (resent) show(notice, t("Код отправлен повторно."));
    emailCode.focus();
    return;
  }
  show(error, payload.error?.message || t("Не получилось зарегистрироваться."));
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  runAuth(async () => {
    if (pendingRegistration) {
      const enteredCode = emailCode.value.trim();
      if (!/^[0-9]{6}$/.test(enteredCode)) {
        emailCode.focus();
        return show(error, t("Введите шестизначный код."));
      }
      await register(pendingRegistration, enteredCode);
      if (!error.hidden) {
        emailCode.focus();
        emailCode.select();
      }
      return;
    }

    const address = email.value.trim();
    if (!address || !password.value) return show(error, t("Заполните почту и пароль."));
    if (mode === "register") {
      if (password.value !== repeat.value) return show(error, t("Пароли не совпадают."));
      return register({ email: address, password: password.value });
    }

    const { ok, status, payload } = await send("/api/auth/login", {
      email: address,
      password: password.value,
      code: code.value.trim() || undefined,
    });
    if (ok) return location.replace(destination());
    if (payload.error?.code === "totp_required") {
      needsCode = true;
      paint();
      return show(notice, t("Введите код из приложения-аутентификатора."));
    }
    if (payload.error?.code === "invalid_totp") {
      needsCode = true;
      paint();
      code.select();
      return show(error, payload.error.message);
    }
    // Закрытый доступ и блокировка — это не ошибка ввода, а состояние
    // учётной записи: повторять пароль бессмысленно, и об этом стоит сказать.
    if (status === 403) return show(notice, payload.error?.message || t("Доступ закрыт."));
    show(error, payload.error?.message || t("Не удалось войти."));
  });
});

resendEmail.addEventListener("click", () => runAuth(() => register(pendingRegistration)));
changeEmail.addEventListener("click", () => {
  pendingRegistration = null;
  emailCode.value = "";
  clearMessages();
  paint();
  email.focus();
});

switchMode.addEventListener("click", () => {
  mode = mode === "login" ? "register" : "login";
  needsCode = false;
  code.value = "";
  clearMessages();
  paint();
  email.focus();
});

// Переключатель темы работает и здесь: человек мог ещё ни разу не войти, а
// смотреть на белый экран ночью уже не хочет.
const themeButton = $("#auth-theme");
function paintTheme() {
  themeButton.innerHTML = window.pagentTheme.icon();
  themeButton.title = t("Тема: {value1}", { value1: t(window.pagentTheme.label()) });
  themeButton.setAttribute("aria-label", t("Тема оформления: {value1}", { value1: t(window.pagentTheme.label()) }));
}
themeButton.addEventListener("click", () => {
  window.pagentTheme.set(window.pagentTheme.next());
  paintTheme();
});
paintTheme();

// После входа вернуться туда, откуда прислали: так агент MCP получает
// согласие на подключение. Принимаем только свою страницу согласия, чтобы
// ссылка на вход не уводила человека на чужой сайт.
function destination() {
  const next = new URLSearchParams(location.search).get("next") || "";
  return next.startsWith("/oauth/authorize?") ? next : "/";
}

// Уже вошли — незачем показывать форму; ни одной учётной записи нет — сразу
// открываем регистрацию, потому что входить пока некому.
paint();
email.focus();
(async () => {
  try {
    const state = await (await fetch("/api/auth/state")).json();
    if (state.authenticated) return location.replace(destination());
    if (state.needsBootstrap) {
      mode = "register";
      $("#auth-bootstrap").hidden = false;
      paint();
    }
  } catch {
    // Состояние не узнали — форма входа всё равно работает.
  }
})();

window.addEventListener("pagent:localechange", () => { paint(); paintTheme(); });
