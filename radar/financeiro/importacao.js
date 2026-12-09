export function cents(value) {
  const clean = String(value).trim().replace(/R\$|BRL|\s/gi, "").replace(/−/g, "-");
  const normalized = clean.includes(",") ? clean.replace(/\./g, "").replace(",", ".") : clean;
  if (!/^[+-]?\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const result = Math.round(Number(normalized) * 100);
  return Number.isSafeInteger(result) && Math.abs(result) <= 99999999999 ? result : null;
}

const cleanKey = value => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
const payment = /^(?:pagamento(?: recebido| efetuado)?(?: (?:da|de) fatura)?|payment|saldo anterior|total(?: da fatura)?)$/i;

function transaction(title, amount, category = "") {
  title = title.trim();
  if (!title || payment.test(cleanKey(title)) || !amount) return null;
  return { title: title.slice(0, 160), amount, category: category.trim() };
}

function csvRows(source, separator) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '"' && quoted && source[i + 1] === '"') {
      field += '"';
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && (char === separator || char === "\n")) {
      row.push(field);
      field = "";
      if (char === "\n") {
        rows.push(row);
        row = [];
      }
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (quoted) throw new Error("Há aspas sem fechamento no CSV.");
  if (row.length || field) rows.push([...row, field]);
  return rows;
}

function fromCsv(source) {
  for (const separator of [";", ",", "\t"]) {
    const rows = csvRows(source, separator);
    const header = rows.findIndex(row => {
      const fields = row.map(cleanKey);
      return fields.some(value => /^(descricao|description|title|titulo|historico|estabelecimento|lancamento|merchant|nome)$/.test(value)) &&
        fields.some(value => /^(valor(?: \(r\$\))?|amount|valor em reais|valor \(brl\)|value)$/.test(value));
    });
    if (header < 0) continue;
    const fields = rows[header].map(cleanKey);
    const title = fields.findIndex(value => /^(descricao|description|title|titulo|historico|estabelecimento|lancamento|merchant|nome)$/.test(value));
    const amount = fields.findIndex(value => /^(valor(?: \(r\$\))?|amount|valor em reais|valor \(brl\)|value)$/.test(value));
    const category = fields.findIndex(value => /^(categoria|category)$/.test(value));
    return rows.slice(header + 1).map(row => transaction(row[title] ?? "", cents(row[amount]), row[category] ?? "")).filter(Boolean);
  }
  throw new Error("O CSV precisa de colunas Descrição e Valor. Também aceita title e amount.");
}

function fromOfx(source) {
  if (!/<CCSTMTRS[\s>]/i.test(source)) throw new Error("Selecione um OFX de cartão de crédito.");
  return [...source.matchAll(/<STMTTRN[\s>][\s\S]*?(?=<\/STMTTRN>|<STMTTRN[\s>]|$)/gi)].flatMap(([record]) => {
    const read = tag => record.match(new RegExp('<' + tag + '>\\s*([^<\\r\\n]+)', 'i'))?.[1].trim() ?? "";
    if (/^(PAYMENT|XFER)$/i.test(read("TRNTYPE"))) return [];
    const item = transaction(read("NAME") || read("MEMO"), -cents(read("TRNAMT")));
    return item ? [item] : [];
  });
}

async function fromPdf(bytes) {
  const pdfjs = await import("../../vendor/pdfjs/build/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("../../vendor/pdfjs/build/pdf.worker.min.mjs", import.meta.url).href;
  const loading = pdfjs.getDocument({ data: bytes, isEvalSupported: false, useWasm: false });
  try {
    const document = await loading.promise;
    if (document.numPages > 60) throw new Error("Selecione uma fatura com até 60 páginas.");
    const rows = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      const lines = new Map();
      for (const item of content.items) {
        if (!item.str?.trim()) continue;
        const y = item.transform[5];
        const key = [...lines.keys()].find(value => Math.abs(value - y) <= 2) ?? y;
        if (!lines.has(key)) lines.set(key, []);
        lines.get(key).push(item);
      }
      for (const line of lines.values()) {
        const text = line.sort((a, b) => a.transform[4] - b.transform[4]).map(item => item.str.trim()).join(" ");
        const match = text.match(/^\d{1,2}[/.\-]\d{1,2}(?:[/.\-]\d{2,4})?\s+(.+?)\s+(?:R\$\s*)?([+\-−]?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?:\s*([CD]|CR|DB|-))?$/i);
        if (!match) continue;
        const amount = cents(match[2]);
        const item = transaction(match[1], /^(C|CR|-)$/i.test(match[3] ?? "") ? -Math.abs(amount) : amount);
        if (item) rows.push(item);
      }
    }
    return rows;
  } catch (error) {
    if (error.name === "PasswordException") throw new Error("O PDF está protegido. Exporte um CSV/OFX ou lance as compras manualmente.");
    throw error;
  } finally {
    await loading.destroy();
  }
}

export async function readInvoice(file) {
  if (file.size > 15 * 1024 * 1024) throw new Error("Selecione um arquivo de até 15 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.pdf$/i.test(file.name)) return fromPdf(bytes);
  const utf8 = new TextDecoder().decode(bytes);
  const source = utf8.includes("�") ? new TextDecoder("windows-1252").decode(bytes) : utf8;
  if (/\.ofx$/i.test(file.name)) return fromOfx(source);
  if (/\.csv$/i.test(file.name)) return fromCsv(source);
  throw new Error("Escolha uma fatura em PDF, CSV ou OFX.");
}
