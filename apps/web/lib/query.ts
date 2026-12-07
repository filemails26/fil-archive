export const operators = ["intitle","subject","from","to","with","after","before","has","type","filename","tag","in"] as const;
export const scopes = ["emails","documents","attachments","contacts","everything"];
export type Filters = Partial<Record<typeof operators[number],string>>;
export function parse(input:string) {
  const filters:Filters = {};
  const words:string[] = [];
  const tokenizer = /(?:(\w+):)?(?:"([^"]*)"|([^\s"]+))/gy;
  let offset = 0;
  while (offset < input.length) {
    if (/\s/.test(input[offset])) { offset++; continue; }
    tokenizer.lastIndex = offset;
    const match = tokenizer.exec(input);
    if (!match) throw new Error("Close the quoted phrase.");
    offset = tokenizer.lastIndex;
    const [,operator,quoted,bare] = match;
    const name = operator === "sent" ? "from" : operator;
    const value = quoted ?? bare;
    if (!name) { words.push(quoted === undefined ? value : '"'+value+'"'); continue; }
    if (!operators.includes(name as keyof Filters)) throw new Error(`Unknown operator: ${name}`);
    filters[name as keyof Filters] = value;
  }
  for (const date of [filters.after,filters.before]) {
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000") ||
        Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date))
      throw new Error("Enter dates as YYYY-MM-DD.");
  }
  if (filters.in && !scopes.includes(filters.in)) throw new Error("Unknown search scope.");
  if (filters.has && !["attachment","none"].includes(filters.has)) throw new Error("Use has:attachment or has:none.");
  return {filters, words:words.join(" ")};
}
export function format(words:string,filters:Filters) {
  return [words,...operators.flatMap(k => filters[k] ? [k+':"'+filters[k]!.replaceAll('"',"")+'"'] : [])].filter(Boolean).join(" ");
}
