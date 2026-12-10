const spreadsheetHeaders = ["Mês", "Tipo", "Descrição", "Categoria", "Data / vencimento", "Valor", "Situação", "ID"];
const purchaseHeaders = ["Mês da fatura", "Cartão", "Descrição", "Categoria", "Valor", "ID da fatura"];
const settingLabels = ["Configuração", "Pensão", "Início da pensão", "Aluguel previsto", "Início do aluguel", "Dia do aluguel"];
const connectionKey = "pac-radar-drive-connection";
const googleScript = "https://accounts.google.com/gsi/client";
const scope = "https://www.googleapis.com/auth/spreadsheets.readonly";
const types = new Map([["Receita", "income"], ["Despesa", "expense"], ["Fatura", "invoice"]]);
const states = new Map([["Pago", true], ["Recebido", true], ["Pendente", false], ["A receber", false], ["A confirmar", null]]);
let googleReady;

function sheetId(value) {
  try {
    const url = new URL(value.trim());
    if (url.origin === "https://docs.google.com") return url.pathname.match(/^\/spreadsheets\/d\/([\w-]+)(?:\/|$)/)?.[1];
  } catch {
    return undefined;
  }
}

function loadGoogle() {
  if (!googleReady) {
    googleReady = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = googleScript;
      script.onload = () => window.google?.accounts?.oauth2 ? resolve() : reject();
      script.onerror = reject;
      document.head.append(script);
    }).catch(() => {
      googleReady = undefined;
      throw new Error("Não foi possível carregar o login do Google.");
    });
  }
  return googleReady;
}

function isoDate(value) {
  if (Number.isInteger(value) && value >= 25569 && value <= 2958465) {
    return new Date((value - 25569) * 86400000).toISOString().slice(0, 10);
  }
  if (typeof value === "string" && /^\d{4}-\d{2}(?:-\d{2})?$/.test(value)) {
    const date = value.length === 7 ? value + "-01" : value;
    const parsed = new Date(date + "T00:00:00Z");
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date) return date;
  }
  return "";
}

function amount(value) {
  const cents = Math.round(value * 100);
  return typeof value === "number" && Number.isSafeInteger(cents) && Math.abs(cents) <= 99999999999 ? cents : null;
}

function label(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function parseSheet(values) {
  const [ledger = [], purchases = [], settings = []] = values;
  if (!spreadsheetHeaders.every((heading, index) => ledger[0]?.[index] === heading) ||
      !purchaseHeaders.every((heading, index) => purchases[0]?.[index] === heading) ||
      !settingLabels.every((name, index) => settings[index]?.[0] === name)) {
    throw new Error("Use a planilha Radar Financeiro com as abas Lançamentos, Compras e Configuração.");
  }

  const records = [];
  const invoices = new Map();
  let warnings = 0;
  for (const [index, row] of ledger.slice(1).entries()) {
    if (!row.some(value => value !== "" && value !== null)) continue;
    const [when, kind, description, category, due, total, state, key] = row;
    const month = isoDate(when).slice(0, 7);
    const date = isoDate(due);
    const type = types.get(kind);
    const title = label(description);
    const value = amount(total);
    const externalId = label(key);
    if (!type || !title || !month || value === null || value < 0 || (due && !date) ||
        (type === "invoice" && externalId && invoices.has(externalId))) {
      warnings++;
      continue;
    }
    const record = { id: externalId || "drive-" + (index + 2), month, date, type, title, amount: value, paid: states.get(state) ?? null };
    if (type === "invoice") {
      record.items = [];
      if (externalId) invoices.set(externalId, record);
    } else record.category = label(category) || "Outros";
    records.push(record);
  }
  for (const row of purchases.slice(1)) {
    if (!row.some(value => value !== "" && value !== null)) continue;
    const [when, , description, category, total, key] = row;
    const invoice = invoices.get(label(key));
    const title = label(description);
    const value = amount(total);
    if (!invoice || invoice.month !== isoDate(when).slice(0, 7) || !title || value === null) {
      warnings++;
      continue;
    }
    invoice.items.push({ title, amount: value, category: label(category) || "A classificar" });
  }

  const profile = {};
  const [, [, rate], [, pensionStart], [, rentAmount], [, rentStart], [, rentDay]] = settings;
  if (typeof rate === "number" && rate >= 0 && rate <= 1 && isoDate(pensionStart)) {
    profile.pensionRate = rate * 100;
    profile.pensionStart = isoDate(pensionStart).slice(0, 7);
  } else if (rate !== "" && rate !== undefined) warnings++;
  if (amount(rentAmount) > 0 && isoDate(rentStart) && Number.isInteger(rentDay) && rentDay >= 1 && rentDay <= 28) {
    profile.rent = { amount: amount(rentAmount), start: isoDate(rentStart).slice(0, 7), day: rentDay };
  } else if (rentAmount !== "" && rentAmount !== undefined) warnings++;
  return { records, profile, warnings };
}

async function readSheet(id, token, signal) {
  const endpoint = new URL("https://sheets.googleapis.com/v4/spreadsheets/" + id + "/values:batchGet");
  for (const range of ["'Lançamentos'!A1:H", "Compras!A1:F", "'Configuração'!A1:B6"]) {
    endpoint.searchParams.append("ranges", range);
  }
  endpoint.searchParams.set("valueRenderOption", "UNFORMATTED_VALUE");
  const response = await fetch(endpoint, { signal, headers: { Authorization: "Bearer " + token } });
  if (response.status === 401) {
    const error = new Error("O acesso venceu. Entre com o Google novamente.");
    error.name = "DriveSessionExpired";
    throw error;
  }
  if (response.status === 403) throw new Error("Confirme o acesso à planilha e se a API Google Sheets está ativada no projeto.");
  if (response.status === 404) throw new Error("A planilha não foi encontrada para esta conta Google.");
  if (!response.ok) throw new Error("O Google Planilhas não respondeu à consulta.");
  const payload = await response.json();
  return parseSheet(payload.valueRanges?.map(range => range.values ?? []) ?? []);
}

export function setupDrive(onChange) {
  const $ = id => document.getElementById(id);
  const panel = $("drive-settings");
  const form = $("drive-form");
  const clientInput = $("drive-client");
  const sheetInput = $("drive-sheet");
  const connect = $("drive-connect");
  const refresh = $("drive-refresh");
  const disconnect = $("drive-disconnect");
  const edit = $("drive-edit");
  const notice = $("drive-status");
  let accessToken = "";
  let request;
  let operation = 0;
  let activeSheet = "";
  let oauthPending = false;
  let pollTimer;
  try {
    const saved = JSON.parse(localStorage.getItem(connectionKey) ?? "{}");
    clientInput.value = typeof saved.client === "string" ? saved.client : "";
    sheetInput.value = typeof saved.sheet === "string" ? saved.sheet : "";
  } catch { /* Connection details can be entered again. */ }

  async function prepareLogin() {
    connect.disabled = true;
    try {
      await loadGoogle();
      connect.disabled = false;
    } catch (error) {
      notice.textContent = error.message + " Feche e reabra a configuração para tentar novamente.";
    }
  }

  async function update(id, version, quiet = false) {
    request?.abort();
    request = new AbortController();
    refresh.disabled = true;
    if (!quiet) notice.textContent = "Carregando dados do Google Planilhas…";
    try {
      const data = await readSheet(id, accessToken, request.signal);
      if (version !== operation) return;
      activeSheet = id;
      edit.href = "https://docs.google.com/spreadsheets/d/" + id + "/edit";
      for (const item of [edit, refresh, disconnect]) item.hidden = false;
      onChange(data);
      if (!pollTimer) pollTimer = window.setInterval(refreshIfVisible, 60000);
      notice.textContent = data.warnings
        ? "Dados do Drive carregados. Revise " + data.warnings + " linhas ou configurações incompletas na planilha."
        : "Dados do Drive carregados.";
    } catch (error) {
      if (version === operation && error.name !== "AbortError") {
        if (error.name === "DriveSessionExpired") {
          accessToken = "";
          stopPolling();
        }
        notice.textContent = error.message;
      }
    } finally {
      if (version === operation) refresh.disabled = !accessToken;
    }
  }

  function stopPolling() {
    window.clearInterval(pollTimer);
    pollTimer = undefined;
  }

  function refreshIfVisible() {
    if (!document.hidden && (!window.frameElement || window.frameElement.getClientRects().length) &&
        accessToken && activeSheet && !oauthPending && !refresh.disabled) update(activeSheet, ++operation, true);
  }

  document.addEventListener("visibilitychange", refreshIfVisible);
  panel.addEventListener("toggle", () => { if (panel.open && !oauthPending) prepareLogin(); });
  form.addEventListener("submit", event => {
    event.preventDefault();
    const client = clientInput.value.trim();
    const sheetUrl = sheetInput.value.trim();
    const id = sheetId(sheetUrl);
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(client) || !id) {
      notice.textContent = "Informe o ID do cliente OAuth e o link da planilha do Google.";
      return;
    }
    const version = ++operation;
    request?.abort();
    oauthPending = true;
    connect.disabled = true;
    notice.textContent = "Autorize o acesso na janela do Google.";
    const ready = () => {
      oauthPending = false;
      connect.disabled = false;
    };
    const failed = () => {
      if (version !== operation) return;
      ready();
      notice.textContent = "O login do Google não foi concluído. Confirme a configuração do cliente OAuth e tente novamente.";
    };
    try {
      const auth = window.google.accounts.oauth2.initTokenClient({
        client_id: client,
        scope,
        include_granted_scopes: false,
        callback: response => {
          if (version !== operation) return;
          if (response.error || !response.access_token) { failed(); return; }
          ready();
          accessToken = response.access_token;
          if (activeSheet) {
            stopPolling();
            activeSheet = "";
            for (const element of [edit, refresh, disconnect]) element.hidden = true;
            onChange(null);
          }
          try {
            localStorage.setItem(connectionKey, JSON.stringify({ client, sheet: sheetUrl }));
          } catch { /* Login also works without saved settings. */ }
          update(id, version);
        },
        error_callback: failed
      });
      auth.requestAccessToken({ prompt: "" });
    } catch { failed(); }
  });
  refresh.addEventListener("click", () => { if (!oauthPending && activeSheet && accessToken) update(activeSheet, ++operation); });
  disconnect.addEventListener("click", () => {
    operation++;
    request?.abort();
    stopPolling();
    accessToken = "";
    activeSheet = "";
    if (oauthPending) {
      oauthPending = false;
      connect.disabled = false;
    }
    for (const item of [edit, refresh, disconnect]) item.hidden = true;
    onChange(null);
    notice.textContent = "Sessão do Drive encerrada.";
  });
  if (panel.open) prepareLogin();
  else if (clientInput.value && sheetInput.value) panel.open = true;
}
