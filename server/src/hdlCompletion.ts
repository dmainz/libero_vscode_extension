import {
  CompletionItemKind,
  InsertTextFormat,
  MarkupKind,
  type CompletionItem,
  type Position,
} from "vscode-languageserver";
import {
  hdlLanguageOf,
  instantiationSnippet,
  portSummary,
  verilogStub,
  vhdlStub,
  type HdlIndex,
  type HdlLanguage,
} from "@libero/core";

/** The document's HDL language from its language id, else its file extension. */
export function documentLanguage(languageId: string, uri: string): HdlLanguage | undefined {
  if (languageId === "verilog" || languageId === "systemverilog") {
    return "verilog";
  }
  if (languageId === "vhdl") {
    return "vhdl";
  }
  return hdlLanguageOf(decodeURIComponent(uri.replace(/[?#].*$/, "")));
}

/**
 * Where an instantiation may start: an identifier alone on the line (Verilog or VHDL), or, in
 * VHDL, `label : name`. Returns the text to replace and the user's instance label, if any.
 */
export function instantiationSite(
  lineText: string,
  language: HdlLanguage,
): { start: number; label?: string } | undefined {
  const bare = /^(\s*)([A-Za-z_][\w$]*)?$/.exec(lineText);
  if (bare) {
    return { start: bare[1]!.length };
  }
  if (language === "vhdl") {
    const labelled = /^(\s*)([A-Za-z]\w*)\s*:\s*([A-Za-z]\w*)?$/.exec(lineText);
    if (labelled) {
      return { start: labelled[1]!.length, label: labelled[2] };
    }
  }
  return undefined;
}

/** Instantiation completions for the macros and components in `index`. */
export async function hdlCompletions(
  index: HdlIndex,
  language: HdlLanguage,
  lineText: string,
  position: Position,
): Promise<CompletionItem[]> {
  const site = instantiationSite(lineText, language);
  if (!site) {
    return [];
  }
  const range = {
    start: { line: position.line, character: site.start },
    end: position,
  };
  const family = index.family || "device";
  const units = await index.units(language);
  return units.map(({ module, kind }) => {
    const component = kind === "component";
    const snippet = instantiationSnippet(
      module,
      language,
      component ? "entity" : "component",
      site.label ?? `${module.name}_0`,
    );
    const decl = language === "verilog" ? verilogStub(module) : vhdlStub(module);
    const where = component
      ? "Project component"
      : `${family} macro${language === "vhdl" && index.macroLibrary ? ` (library ${index.macroLibrary})` : ""}`;
    return {
      label: module.name,
      kind: component ? CompletionItemKind.Module : CompletionItemKind.Class,
      detail: `${where}: ${portSummary(module)}`,
      documentation: {
        kind: MarkupKind.Markdown,
        value: `${where}\n\n\`\`\`${language}\n${decl}\`\`\``,
      },
      // Components sort before macros; the label decides within each group.
      sortText: `${component ? "0" : "1"}${module.name.toLowerCase()}`,
      filterText: site.label ? `${site.label} : ${module.name}` : module.name,
      insertTextFormat: InsertTextFormat.Snippet,
      textEdit: { range, newText: snippet },
    };
  });
}
