/**
 * The compile resource report (<root>_compile_netlist_resources.xml, or .html from the GUI),
 * written when Place and Route compiles the netlist (Libero 2026.1). Sections: "Device
 * Selection", "Source Files", "Options", "Resource Usage" (Type, Used, Total, Percentage;
 * sub-rows start with "-- "), "Detailed Logic Resource Usage", and more.
 */
import { keyValues, reportNumber, textsOf, type ReportDoc, type ReportTable } from "./reportDoc";

export interface UtilizationRow {
  type: string;
  used: number;
  total: number;
  percent: number;
  /** 0 for a resource, 1 for a "-- " sub-row. */
  level: number;
}

export interface UtilizationReport {
  title: string;
  date?: string;
  device: Record<string, string>;
  resources: UtilizationRow[];
  /** Every section's tables by section name, as written. */
  tables: { name: string; table: ReportTable }[];
}

export function parseUtilizationReport(doc: ReportDoc): UtilizationReport {
  const date = textsOf(doc.items).find((t) => t.startsWith("Date:"));
  const report: UtilizationReport = {
    title: doc.title,
    device: {},
    resources: [],
    tables: [],
  };
  if (date) {
    report.date = date.slice(5).trim();
  }
  // XML: an empty <section><name>…</name></section> is followed by its table at the same level.
  // HTML: the table sits inside the section. Pair each table with the latest section name.
  let name = "";
  const visit = (items: ReportDoc["items"]) => {
    for (const it of items) {
      if (it.kind === "section") {
        name = it.section.name;
        visit(it.section.items);
      } else if (it.kind === "table" && name) {
        report.tables.push({ name, table: it.table });
      }
    }
  };
  visit(doc.items);
  report.device = keyValues(report.tables.find((t) => t.name === "Device Selection")?.table);
  const usage = report.tables.find((t) => t.name === "Resource Usage")?.table;
  if (usage) {
    const i = (h: string) => usage.header.indexOf(h);
    const [ti, ui, toti, pi] = [i("Type"), i("Used"), i("Total"), i("Percentage")];
    for (const r of usage.rows) {
      const raw = r[ti] ?? "";
      const used = reportNumber(r[ui]);
      const total = reportNumber(r[toti]);
      if (used === undefined || total === undefined) {
        continue;
      }
      const level = /^--\s*/.test(raw) ? 1 : 0;
      report.resources.push({
        type: raw.replace(/^--\s*/, "").trim(),
        used,
        total,
        percent: reportNumber(r[pi]) ?? (total > 0 ? (100 * used) / total : 0),
        level,
      });
    }
  }
  return report;
}

/** Fabric resources worth showing first: 4LUT, DFF, I/O, RAM, Math (others follow). */
export const HEADLINE_RESOURCES = ["4LUT", "DFF", "User I/O", "uSRAM", "LSRAM", "Math"];
