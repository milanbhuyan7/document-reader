import type { AI } from "../server/ai";

export function policyPdf(amount: number) {
  const page = (rows: [number, number, string][]) =>
    rows.map(([x, y, text]) => `BT /F1 14 Tf ${x} ${y} Td (${text}) Tj ET\n`).join("");
  const first = page([[60, 725, "Atlas Travel Policy"], [60, 690, "This policy applies to domestic business trips."]]);
  const second = page([
    [60, 725, "Domestic expense limits"],
    [60, 681, "Expense category"], [330, 681, "Maximum per night"],
    [60, 654, "Standard hotel"], [330, 654, `USD ${amount}`],
    [60, 627, "Conference hotel"], [330, 627, "USD 240"],
  ]);
  const stream = (value: string) => `<< /Length ${Buffer.byteLength(value)} >>\nstream\n${value}endstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", stream(first), stream(second),
  ];
  let data = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(data);
    data += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(data);
  data += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  data += offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  data += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(data);
}

export const fixtureAI: AI = {
  enabled: true,
  embeddingModel: "fixture",
  async embed(input) {
    return input.map(text => /hotel|travel/i.test(text) ? [1, 0] : [0, 1]);
  },
  async flagged(input) {
    return input === "test moderation flag";
  },
  async answer(question, _history, sources) {
    const source = sources.find(item => /Standard hotel[^\n]*USD \d+/.test(item.text));
    const match = source?.text.match(/Standard hotel[^\n]*USD (\d+)/);
    if (!source || !match || !/standard hotel|invented|moderated output/i.test(question)) return { status: "insufficient", claims: [] };
    return { status: "answered", claims: [{
      text: question === "moderated output standard hotel" ? "test moderation flag" : `The maximum for a standard hotel is USD ${match[1]} per night.`,
      evidence: [{ source: source.source, quote: question === "invented" ? "Standard hotel | USD 9999" : match[0] }],
    }] };
  },
};
