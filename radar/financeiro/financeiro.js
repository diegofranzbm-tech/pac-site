import { cents, readInvoice } from "./importacao.js";
import { setupDrive } from "./drive.js?v=4";

const key = "pac-radar-financeiro-v1";
const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const money = amount => brl.format(amount / 100);
const localDate = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(new Date());
const $ = id => document.getElementById(id);
const month = $("month");
const entry = $("entry");
const invoice = $("invoice");
const status = $("status");
const categories = ["Aluguel", "Pensão", "Condomínio", "Internet", "Mercado", "Alimentação", "Transporte", "Saúde", "Educação", "Lazer", "Assinaturas", "Outros"];
const incomeCategories = ["Salário", "Receita extra", "Outras receitas"];
const cardCategories = ["Mercado", "Alimentação", "Transporte", "Saúde", "Educação", "Lazer", "Assinaturas", "Compras", "Pets", "Tarifas e juros", "A classificar"];
let records = [];
let profile = {};
let driveData = null;
let editingEntry = null;
let editingInvoice = null;
let importing = false;
let available = true;

try {
  const saved = JSON.parse(localStorage.getItem(key) ?? "[]");
  if (Array.isArray(saved)) records = saved;
  else if (Array.isArray(saved.records)) {
    records = saved.records;
    profile = saved.profile ?? {};
  } else throw new Error();
} catch {
  available = false;
  status.textContent = "Não foi possível ler os dados locais. O salvamento está indisponível.";
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(text, action) {
  const element = node("button", text, "secondary");
  element.type = "button";
  element.addEventListener("click", action);
  return element;
}

function commit(next, message, nextProfile = profile) {
  try {
    if (!available) throw new Error();
    localStorage.setItem(key, JSON.stringify({ records: next, profile: nextProfile }));
    records = next;
    profile = nextProfile;
    status.textContent = message;
    render();
    return true;
  } catch {
    status.textContent = "Não foi possível salvar no navegador. Verifique se o armazenamento local está disponível.";
    return false;
  }
}

function options(select, values, selected) {
  select.replaceChildren(...values.map(value => new Option(value, value, false, value === selected)));
}

function entryOptions(category, paid = entry.elements.paid.value) {
  const isIncome = entry.elements.type.value === "income";
  options(entry.elements.category, isIncome ? incomeCategories : categories, category);
  entry.elements.paid.replaceChildren(
    new Option(isIncome ? "A receber" : "Pendente", "false", false, paid === "false"),
    new Option(isIncome ? "Recebido" : "Pago", "true", false, paid === "true"),
    new Option("A confirmar", "unknown", false, paid === "unknown")
  );
}

function guessCategory(title, original) {
  const key = (original || title).normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const rules = [
    ["Mercado", /mercado|supermerc|atacad|angeloni|bistek|hortifruti/],
    ["Alimentação", /alimenta|restaur|ifood|lanch|pizz|padari|cafe/],
    ["Transporte", /transporte|uber|99app|posto|combust|estacion/],
    ["Saúde", /saude|farmac|drog|clinica|hospital/],
    ["Educação", /educa|curso|escola|faculdade/],
    ["Lazer", /lazer|cinema|teatro|show/],
    ["Assinaturas", /assinatura|spotify|netflix|disney|prime video/],
    ["Compras", /compras|amazon|shopee|magalu|roupa/]
  ];
  return rules.find(([, pattern]) => pattern.test(key))?.[0] ?? "A classificar";
}

function reconcile() {
  const values = [...$("review").querySelectorAll("tbody tr")].map(row => cents(row.cells[1].firstElementChild.value));
  const total = cents(invoice.elements.amount.value);
  const reviewed = values.reduce((sum, value) => sum + (value ?? 0), 0);
  const difference = total === null ? "" : " · Diferença para o total da fatura: " + money(total - reviewed);
  $("reconciliation").textContent = values.length ? "Compras e créditos em revisão: " + money(reviewed) + difference : "";
}

function addLine(item = {}) {
  const review = $("review");
  if (!review.firstChild) {
    const table = node("table");
    const header = table.createTHead().insertRow();
    for (const label of ["Compra ou crédito", "Valor (R$)", "Categoria", "Ação"]) header.append(node("th", label));
    table.createTBody();
    const wrap = node("div", undefined, "table-wrap");
    wrap.append(table);
    review.append(wrap);
  }
  const row = review.querySelector("tbody").insertRow();
  const title = node("input");
  title.required = true;
  title.maxLength = 160;
  title.value = item.title ?? "";
  title.setAttribute("aria-label", "Descrição da compra ou crédito");
  const value = node("input");
  value.required = true;
  value.inputMode = "decimal";
  value.value = item.amount == null ? "" : (item.amount / 100).toFixed(2).replace(".", ",");
  value.setAttribute("aria-label", "Valor da compra ou crédito");
  const category = node("select");
  category.setAttribute("aria-label", "Categoria da compra");
  options(category, cardCategories, cardCategories.includes(item.category) ? item.category : guessCategory(title.value, item.category));
  row.insertCell().append(title);
  row.insertCell().append(value);
  row.insertCell().append(category);
  row.insertCell().append(button("Remover", () => {
    row.remove();
    review.hidden = !review.querySelector("tbody tr");
    reconcile();
  }));
  review.hidden = false;
  return title;
}

function resetEntry() {
  entry.reset();
  editingEntry = null;
  entryOptions();
  $("save-entry").textContent = "Adicionar lançamento";
  $("cancel-edit").hidden = true;
}

function resetInvoice() {
  invoice.reset();
  editingInvoice = null;
  $("review").replaceChildren();
  $("review").hidden = true;
  $("cancel-invoice").hidden = true;
  $("save-invoice").textContent = "Salvar fatura";
  $("import-status").textContent = "";
  reconcile();
}

function edit(record) {
  if (importing) return;
  const isInvoice = record.type === "invoice";
  const form = isInvoice ? invoice : entry;
  if (isInvoice) {
    resetInvoice();
    editingInvoice = record.id;
    $("cancel-invoice").hidden = false;
    $("save-invoice").textContent = "Atualizar fatura";
    record.items.forEach(addLine);
  } else {
    resetEntry();
    editingEntry = record.id;
    entry.elements.type.value = record.type;
    entryOptions(record.category, String(record.paid));
    $("cancel-edit").hidden = false;
    $("save-entry").textContent = "Atualizar lançamento";
  }
  form.elements.title.value = record.title;
  form.elements.amount.value = (record.amount / 100).toFixed(2).replace(".", ",");
  form.elements.date.value = record.date;
  form.elements.paid.value = record.paid === null ? "unknown" : String(record.paid);
  if (isInvoice) reconcile();
  form.elements.title.focus();
}

function readForm(form, type, id) {
  const data = new FormData(form);
  const amount = cents(data.get("amount"));
  const title = data.get("title").trim();
  if (amount === null || amount < 0 || (!amount && type !== "invoice") || !title || !month.value) {
    status.textContent = "Informe mês, descrição e um valor válido em reais.";
    return null;
  }
  return { id: id ?? crypto.randomUUID(), month: month.value, type, title, amount, date: data.get("date"), paid: data.get("paid") === "unknown" ? null : data.get("paid") === "true" };
}

function save(record, message) {
  const next = records.some(item => item.id === record.id)
    ? records.map(item => item.id === record.id ? record : item)
    : [...records, record];
  return commit(next, message);
}

entry.addEventListener("submit", event => {
  event.preventDefault();
  const record = readForm(entry, entry.elements.type.value, editingEntry);
  if (record && save({ ...record, category: entry.elements.category.value }, "Lançamento salvo.")) resetEntry();
});

invoice.addEventListener("submit", event => {
  event.preventDefault();
  if (importing) return;
  const record = readForm(invoice, "invoice", editingInvoice);
  if (!record) return;
  const items = [];
  for (const row of $("review").querySelectorAll("tbody tr")) {
    const [title, value, category] = row.querySelectorAll("input, select");
    const amount = cents(value.value);
    if (!title.value.trim() || !amount) {
      $("import-status").textContent = "Revise as compras. Cada linha precisa de descrição e valor diferente de zero.";
      value.focus();
      return;
    }
    items.push({ title: title.value.trim(), amount, category: category.value });
  }
  const duplicate = records.some(item => item.type === "invoice" && item.id !== record.id &&
    item.month === record.month && item.title.toLowerCase() === record.title.toLowerCase());
  if (duplicate && !confirm("Já existe uma fatura com este nome no mês. Salvar outra?")) return;
  if (save({ ...record, items }, "Fatura salva.")) resetInvoice();
});

$("file").addEventListener("change", async event => {
  const [file] = event.target.files;
  if (!file || importing) return;
  importing = true;
  for (const control of invoice.elements) control.disabled = true;
  month.disabled = true;
  $("import-status").textContent = "Lendo a fatura neste navegador…";
  try {
    const items = await readInvoice(file);
    if (!items.length) {
      $("import-status").textContent = "Nenhum lançamento reconhecido. Experimente CSV/OFX ou adicione as compras manualmente.";
      return;
    }
    if (items.length > 1000) throw new Error("O arquivo tem mais de mil lançamentos. Divida a importação.");
    if ($("review").querySelector("tbody tr") && !confirm("Substituir as compras atuais pelas compras deste arquivo?")) {
      $("import-status").textContent = "As compras em revisão foram mantidas.";
      return;
    }
    $("review").replaceChildren();
    items.forEach(addLine);
    reconcile();
    $("import-status").textContent = items.length + " lançamentos encontrados. Confira com a fatura original, inclusive o sinal dos créditos.";
  } catch (error) {
    $("import-status").textContent = "Falha na leitura. " + error.message;
  } finally {
    importing = false;
    for (const control of invoice.elements) control.disabled = false;
    month.disabled = false;
    event.target.value = "";
  }
});

const sum = items => items.reduce((total, item) => total + item.amount, 0);
const empty = text => node("p", text, "hint");
const overdue = item => item.paid === false && item.date && item.date < localDate();

function chart(id, values, message) {
  const target = $(id);
  const max = Math.max(0, ...values.map(([, value]) => value));
  target.replaceChildren();
  if (!max) target.append(empty(message));
  else for (const [label, value] of values) {
    const item = node("div");
    const heading = node("div", undefined, "bar-label");
    heading.append(node("span", label), node("strong", money(value)));
    const bar = node("progress");
    bar.max = max;
    bar.value = value;
    bar.setAttribute("aria-label", label + " " + money(value));
    item.append(heading, bar);
    target.append(item);
  }
}

function ledger(items) {
  const target = $("entries");
  target.replaceChildren();
  if (!items.length) {
    target.append(empty("Nenhum lançamento neste mês."));
    return;
  }
  const table = node("table");
  const head = table.createTHead().insertRow();
  for (const title of ["Descrição", "Valor", "Data", "Situação", ...(driveData ? [] : ["Ações"])]) head.append(node("th", title));
  const body = table.createTBody();
  for (const item of items) {
    const row = body.insertRow();
    const label = row.insertCell();
    label.append(node("strong", item.title), node("span", item.category ?? "Cartão", "meta"));
    row.insertCell().append(node("span", money(item.amount), "amount"));
    row.insertCell().textContent = item.date ? item.date.split("-").reverse().join("/") : "—";
    const paid = item.type === "income" ? "Recebido" : "Pago";
    const pending = item.paid === null ? "A confirmar" : item.type === "income" ? "A receber" : overdue(item) ? "Vencido" : "Pendente";
    row.insertCell().append(node("span", item.paid ? paid : pending, pending === "Vencido" ? "overdue" : ""));
    if (driveData) continue;
    const actions = node("div", undefined, "actions");
    actions.append(
      button(item.paid ? "Reabrir" : item.type === "income" ? "Receber" : "Marcar pago", () => {
        save({ ...item, paid: !item.paid }, "Situação atualizada.");
        if (editingEntry === item.id) entry.elements.paid.value = String(!item.paid);
        if (editingInvoice === item.id) invoice.elements.paid.value = String(!item.paid);
      }),
      ...(item.paid === null ? [button("Confirmar pendência", () => save({ ...item, paid: false }, "Pendência confirmada."))] : []),
      button("Editar", () => edit(item)),
      button("Excluir", () => {
        if (!confirm("Excluir “" + item.title + "” deste mês?")) return;
        if (commit(records.filter(record => record.id !== item.id), "Lançamento excluído.")) {
          if (editingEntry === item.id) resetEntry();
          if (editingInvoice === item.id) resetInvoice();
        }
      })
    );
    row.insertCell().append(actions);
  }
  const wrap = node("div", undefined, "table-wrap");
  wrap.append(table);
  target.append(wrap);
}

function render() {
  const source = driveData ?? { records, profile };
  const items = source.records.filter(item => item.month === month.value)
    .sort((a, b) => Number(a.paid) - Number(b.paid) || (a.date || "9999").localeCompare(b.date || "9999"));
  const incomes = items.filter(item => item.type === "income");
  const expenses = items.filter(item => item.type !== "income");
  const revenue = sum(incomes), received = sum(incomes.filter(item => item.paid));
  const expectedIncome = sum(incomes.filter(item => item.paid === false));
  const unconfirmedIncome = revenue - received - expectedIncome;
  const spending = sum(expenses), paid = sum(expenses.filter(item => item.paid));
  const pending = sum(expenses.filter(item => item.paid === false));
  const unknown = sum(expenses.filter(item => item.paid === null));
  const pensionApplies = !source.profile.pensionStart || month.value >= source.profile.pensionStart;
  const rate = pensionApplies ? (source.profile.pensionRate ?? 0) : 0;
  const pension = Math.round(revenue * rate / 100);
  const pensionBooked = sum(expenses.filter(item => item.category === "Pensão"));
  const reserve = Math.max(0, pension - pensionBooked);
  const rent = source.profile.rent;
  const needsRent = Boolean(rent && rent.start <= month.value && !expenses.some(item => item.category === "Aluguel"));
  const rentReserve = needsRent ? rent.amount : 0;
  const balance = revenue - spending - reserve - rentReserve;
  const plan = $("plan");
  const details = [];
  if (rate) details.push("Pensão estimada (" + rate + "% da receita líquida registrada): " + money(pension) + ".");
  if (needsRent) details.push("Aluguel previsto: " + money(rent.amount) + ", dia " + rent.day + ".");
  plan.hidden = !details.length;
  plan.textContent = details.join(" ");
  $("rent").hidden = Boolean(driveData) || !needsRent;
  const summaries = [["Receita prevista", revenue], ["Despesas", spending], ["Já pago", paid], ["A pagar", pending],
    ["Despesas a confirmar", unknown], ["Saldo em caixa", received - paid], ["Saldo previsto", balance]];
  $("metrics").replaceChildren(...summaries.map(([label, amount]) => {
    const metric = node("div", undefined, "metric");
    metric.append(node("span", label), node("strong", money(amount)));
    return metric;
  }));
  chart("flow", [["Recebido", received], ["A receber", expectedIncome], ["Receitas a confirmar", unconfirmedIncome],
    ["Já pago", paid], ["A pagar", pending], ["Despesas a confirmar", unknown]], "Adicione lançamentos para ver o fluxo do mês.");

  const grouped = new Map();
  const purchases = [];
  const add = (category, amount) => grouped.set(category, (grouped.get(category) ?? 0) + amount);
  let adjustment = 0;
  for (const item of expenses) {
    if (item.type === "invoice") {
      for (const purchase of item.items) {
        add(purchase.category, purchase.amount);
        if (purchase.amount > 0) purchases.push(purchase);
      }
      adjustment += item.amount - sum(item.items);
    } else {
      add(item.category, item.amount);
    }
  }
  add("Ajustes e compras sem detalhe", adjustment);
  const ranked = [...grouped].filter(([, amount]) => amount > 0).sort((a, b) => b[1] - a[1]);
  chart("categories", ranked, "Adicione despesas para comparar categorias.");
  purchases.sort((a, b) => b.amount - a.amount);
  chart("purchases", purchases.slice(0, 5).map(item => [item.title, item.amount]), "Importe ou registre compras de cartão para ver o ranking.");
  ledger(items);

  const suggestions = [];
  const late = sum(expenses.filter(overdue));
  if (unconfirmedIncome) suggestions.push("Confirme no extrato o recebimento de " + money(unconfirmedIncome) + " em receitas registradas.");
  if (unknown) suggestions.push("Confirme os pagamentos de " + money(unknown) + " em faturas sem quitação verificada.");
  if (late) suggestions.push("Priorize " + money(late) + " em contas vencidas. Confira os encargos e os vencimentos na lista.");
  if (!revenue) suggestions.push("Registre a receita mensal para calcular quanto sobra após as despesas.");
  else if (balance < 0) suggestions.push("O orçamento está " + money(-balance) + " acima da receita. Busque reduzir ou renegociar despesas para cobrir essa diferença.");
  else if (balance > 0) suggestions.push("A sobra projetada é " + money(balance) + ". Depois de cobrir os vencimentos, considere reservar parte para imprevistos.");
  if (pending + reserve + rentReserve > Math.max(0, received - paid)) suggestions.push("O saldo em caixa é menor que as contas em aberto. Compare os próximos vencimentos com as datas de recebimento.");
  if (revenue && reserve) suggestions.push("Separe " + money(reserve) + " para a pensão ainda sem lançamento. Ao registrá-la na categoria Pensão, o saldo se ajusta automaticamente.");
  const main = ranked.find(([category]) => !["A classificar", "Ajustes e compras sem detalhe", "Pensão"].includes(category));
  if (main) {
    const [category, amount] = main;
    const fixed = ["Aluguel", "Condomínio", "Internet"].includes(category);
    suggestions.push(category + " é a maior categoria identificada (" + money(amount) + "). " +
      (fixed ? "Revise reajustes, contratos e oportunidades de negociação." :
        "Uma redução de 10% nessa categoria liberaria cerca de " + money(Math.round(amount / 10)) + "."));
  }
  if (adjustment || grouped.get("A classificar")) suggestions.push("Revise as categorias e os totais das faturas para identificar melhor os gastos.");
  $("insights").replaceChildren(...suggestions.map(text => node("li", text)));
}

$("add-line").addEventListener("click", () => {
  addLine().focus();
  reconcile();
});
invoice.addEventListener("input", reconcile);
$("cancel-edit").addEventListener("click", resetEntry);
$("cancel-invoice").addEventListener("click", resetInvoice);
entry.elements.type.addEventListener("change", () => entryOptions(null, "false"));
month.value = localDate().slice(0, 7);
let activeMonth = month.value;
function applyMonth() {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month.value)) month.value = activeMonth;
  if (month.value === activeMonth) return;
  if ((editingEntry || editingInvoice) && !confirm("Sair da edição e trocar o mês de referência?")) {
    month.value = activeMonth;
    return;
  }
  activeMonth = month.value;
  if (editingEntry) resetEntry();
  if (editingInvoice) resetInvoice();
  render();
}

function shiftMonth(offset) {
  const date = new Date(activeMonth + "-01T12:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + offset);
  month.value = date.toISOString().slice(0, 7);
  applyMonth();
}

month.addEventListener("change", applyMonth);
$("previous-month").addEventListener("click", () => shiftMonth(-1));
$("next-month").addEventListener("click", () => shiftMonth(1));
entryOptions();
render();
setupDrive(data => {
  driveData = data;
  for (const element of document.querySelectorAll("[data-local]")) element.hidden = Boolean(data);
  render();
});

if (window.parent !== window) {
  new ResizeObserver(() => {
    window.parent.postMessage({ financeHeight: Math.ceil(document.querySelector("main").getBoundingClientRect().height) }, location.origin);
  }).observe(document.querySelector("main"));
}

function validAmount(value) {
  return Number.isSafeInteger(value) && Math.abs(value) <= 99999999999;
}

function validText(value, max) {
  return typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= max;
}

function validRecord(item) {
  if (!item || !validText(item.id, 120) || !validText(item.title, 100) ||
      typeof item.month !== "string" || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(item.month) ||
      !validAmount(item.amount) || item.amount < 0 || ![true, false, null].includes(item.paid)) return false;
  const datedInMonth = typeof item.date === "string" && item.date.startsWith(item.month + "-") &&
    /^\d{4}-\d{2}-(?:0[1-9]|[12]\d|3[01])$/.test(item.date);
  if (item.type === "income") {
    return item.amount > 0 && incomeCategories.includes(item.category) && (item.date === "" || datedInMonth);
  }
  return item.type === "invoice" && datedInMonth &&
    Array.isArray(item.items) && item.items.length <= 1000 && item.items.every(purchase =>
      validText(purchase?.title, 160) && validAmount(purchase.amount) && cardCategories.includes(purchase.category));
}

$("bundle").addEventListener("change", async event => {
  const input = event.target;
  const [file] = input.files;
  if (!file) return;
  const feedback = $("bundle-status");
  input.disabled = true;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error("Arquivo maior que 5 MB.");
    const data = JSON.parse(await file.text());
    if (data?.format !== "pac-financeiro-v1" || !Array.isArray(data.records) || data.records.length > 500 ||
        !data.records.every(validRecord)) throw new Error("O arquivo contém lançamentos inválidos.");
    const config = data.profile ?? {};
    const rent = config.rent;
    if (config.pensionRate !== undefined && (!Number.isFinite(config.pensionRate) || config.pensionRate < 0 || config.pensionRate > 100))
      throw new Error("Percentual de pensão inválido.");
    if (config.pensionStart !== undefined && (typeof config.pensionStart !== "string" ||
        !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(config.pensionStart)))
      throw new Error("Mês inicial da pensão inválido.");
    if (rent && (!validAmount(rent.amount) || rent.amount <= 0 || !Number.isInteger(rent.day) ||
        rent.day < 1 || rent.day > 28 || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(rent.start)))
      throw new Error("Dados de aluguel inválidos.");
    const next = [...records];
    for (const item of data.records) {
      if (next.some(record => record.id === item.id || (record.type === item.type &&
          record.month === item.month && record.amount === item.amount &&
          record.title.toLowerCase() === item.title.toLowerCase()))) continue;
      next.push(item);
    }
    const nextProfile = { ...profile };
    if (config.pensionRate !== undefined) nextProfile.pensionRate = config.pensionRate;
    if (config.pensionStart !== undefined) nextProfile.pensionStart = config.pensionStart;
    if (rent) nextProfile.rent = rent;
    const added = next.length - records.length;
    if (commit(next, "Histórico atualizado.", nextProfile)) {
      feedback.textContent = added + " lançamentos importados. " + (data.records.length - added) + " já cadastrados.";
    } else feedback.textContent = "O navegador não conseguiu salvar a importação.";
  } catch (error) {
    feedback.textContent = "Falha na importação. " + error.message;
  } finally {
    input.value = "";
    input.disabled = false;
  }
});

$("rent").addEventListener("click", () => {
  const rent = profile.rent;
  if (!rent || month.value < rent.start || records.some(record => record.month === month.value && record.category === "Aluguel")) return;
  save({ id: crypto.randomUUID(), month: month.value, type: "expense", title: "Aluguel",
    category: "Aluguel", amount: rent.amount, date: month.value + "-" + String(rent.day).padStart(2, "0"), paid: false },
  "Aluguel adicionado.");
});
