/** Port and parameter declarations of an HDL module, Verilog module or VHDL entity/component. */

export type HdlLanguage = "verilog" | "vhdl";

export type PortDirection = "input" | "output" | "inout";

export interface HdlPort {
  name: string;
  direction: PortDirection;
  /** Verilog range as written ("[5:0]") or VHDL type ("std_logic_vector(5 downto 0)"); empty for a scalar Verilog port. */
  type: string;
}

export interface HdlParam {
  name: string;
  /** Default value as written, "" when none. */
  value: string;
  /** VHDL generic type; "" for Verilog. */
  type: string;
}

export interface HdlModule {
  name: string;
  language: HdlLanguage;
  params: HdlParam[];
  ports: HdlPort[];
  /** File the declaration came from and its 1-based line. */
  file: string;
  line: number;
}
