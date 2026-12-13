import type { HdlLanguage, HdlModule, HdlPort } from "./model";

/** How the instantiated unit is referenced in VHDL: a library component or `entity work.X`. */
export type VhdlStyle = "component" | "entity";

/** Escapes text for a VS Code / LSP snippet placeholder. */
function esc(s: string): string {
  return s.replace(/[$}\\]/g, (c) => `\\${c}`);
}

/**
 * A complete instantiation of `mod` in `language`, as a snippet: tab stops for the instance name,
 * each parameter (default value pre-filled) and each port connection.
 */
export function instantiationSnippet(
  mod: HdlModule,
  language: HdlLanguage,
  vhdlStyle: VhdlStyle = "component",
  instance = `${mod.name}_0`,
): string {
  let stop = 1;
  const inst = `\${${stop++}:${esc(instance)}}`;
  const params = mod.params.map((p) => ({ name: p.name, value: `\${${stop++}:${esc(p.value)}}` }));
  const ports = mod.ports.map((p) => ({ name: p.name, value: `\${${stop++}}` }));
  if (language === "verilog") {
    const lines: string[] = [];
    if (params.length > 0) {
      lines.push(`${mod.name} #(`);
      lines.push(params.map((p) => `    .${p.name}(${p.value})`).join(",\n"));
      lines.push(`) ${inst} (`);
    } else {
      lines.push(`${mod.name} ${inst} (`);
    }
    if (ports.length > 0) {
      lines.push(ports.map((p) => `    .${p.name}(${p.value})`).join(",\n"));
    }
    lines.push(");");
    return lines.join("\n");
  }
  const unit = vhdlStyle === "entity" ? `entity work.${mod.name}` : mod.name;
  const lines = [`${inst} : ${unit}`];
  if (params.length > 0) {
    lines.push("    generic map (");
    lines.push(params.map((p) => `        ${p.name} => ${p.value}`).join(",\n"));
    lines.push("    )");
  }
  if (ports.length > 0) {
    lines.push("    port map (");
    lines.push(ports.map((p) => `        ${p.name} => ${p.value}`).join(",\n"));
    lines.push("    )");
  }
  lines[lines.length - 1] += ";";
  return lines.join("\n");
}

/** One-line port summary for completion details: "A, B → Y". */
export function portSummary(mod: HdlModule): string {
  const by = (d: HdlPort["direction"]) => mod.ports.filter((p) => p.direction === d).map((p) => p.name);
  const parts = [by("input").join(", "), by("output").join(", ")];
  const io = by("inout");
  return `${parts[0] || "—"} → ${parts[1] || "—"}${io.length ? ` ↔ ${io.join(", ")}` : ""}`;
}

/** A Verilog declaration with ports and parameters only, for hover text and stub files. */
export function verilogStub(mod: HdlModule): string {
  const params = mod.params.map((p) => `parameter ${p.name}${p.value ? ` = ${p.value}` : ""}`);
  const vlogType = (p: HdlPort) => {
    const r = verilogRange(p.type);
    return r ? `${r} ` : "";
  };
  const ports = mod.ports.map((p) => `${p.direction} ${vlogType(p)}${p.name}`);
  const head = params.length
    ? `module ${mod.name} #(\n  ${params.join(",\n  ")}\n) (`
    : `module ${mod.name} (`;
  return `${head}\n  ${ports.join(",\n  ")}\n);\nendmodule\n`;
}

/** "[5:0]" stays; "std_logic_vector(5 downto 0)" becomes "[5:0]"; anything else is a scalar. */
export function verilogRange(type: string): string {
  if (type.startsWith("[")) {
    return type;
  }
  const m = /\(\s*(.+?)\s+(downto|to)\s+(.+?)\s*\)/i.exec(type);
  return m ? `[${m[1]}:${m[3]}]` : "";
}

/** "[5:0]" becomes "std_logic_vector(5 downto 0)"; a VHDL type stays; empty is std_logic. */
export function vhdlType(type: string): string {
  const m = /^\[\s*(.+?)\s*:\s*(.+?)\s*\]$/.exec(type);
  if (m) {
    return `std_logic_vector(${m[1]} downto ${m[2]})`;
  }
  return type || "std_logic";
}

const VHDL_DIR = { input: "in", output: "out", inout: "inout" } as const;

/** A VHDL entity with generics and ports only. */
export function vhdlStub(mod: HdlModule): string {
  const lines = ["library ieee;", "use ieee.std_logic_1164.all;", `entity ${mod.name} is`];
  if (mod.params.length > 0) {
    const gs = mod.params.map(
      (p) => `    ${p.name} : ${p.type || "integer"}${p.value ? ` := ${p.value}` : ""}`,
    );
    lines.push("  generic (", gs.join(";\n"), "  );");
  }
  if (mod.ports.length > 0) {
    const ps = mod.ports.map((p) => `    ${p.name} : ${VHDL_DIR[p.direction]} ${vhdlType(p.type)}`);
    lines.push("  port (", ps.join(";\n"), "  );");
  }
  lines.push(`end entity ${mod.name};`, "");
  return lines.join("\n");
}

/** A VHDL component declaration with generics and ports only. */
export function vhdlComponent(mod: HdlModule): string {
  const lines = [`  component ${mod.name}`];
  if (mod.params.length > 0) {
    const gs = mod.params.map(
      (p) => `      ${p.name} : ${p.type || "integer"}${p.value ? ` := ${p.value}` : ""}`,
    );
    lines.push("    generic (", gs.join(";\n"), "    );");
  }
  if (mod.ports.length > 0) {
    const ps = mod.ports.map((p) => `      ${p.name} : ${VHDL_DIR[p.direction]} ${vhdlType(p.type)}`);
    lines.push("    port (", ps.join(";\n"), "    );");
  }
  lines.push("  end component;", "");
  return lines.join("\n");
}

/**
 * A stub file for a whole macro library. Verilog: one module per macro. VHDL: a `components`
 * package, as designs use it (`library polarfire; use polarfire.components.all;`).
 */
export function stubFile(mods: HdlModule[], language: HdlLanguage, header: string): string {
  if (language === "verilog") {
    return [`// ${header}`, "", ...mods.map(verilogStub)].join("\n");
  }
  return [
    `-- ${header}`,
    "library ieee;",
    "use ieee.std_logic_1164.all;",
    "",
    "package components is",
    "",
    ...mods.map(vhdlComponent),
    "end package components;",
    "",
  ].join("\n");
}
