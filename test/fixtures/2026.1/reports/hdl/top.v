// Matches constraints/netlist/top.vm: a synchronized enable driving a counter.
module sync2 (
  input  wire clk,
  input  wire d,
  output wire q
);
  reg s1, s2;
  always @(posedge clk) begin
    s1 <= d;
    s2 <= s1;
  end
  assign q = s2;
endmodule

module counter #(
  parameter W = 8
) (
  input  wire         clk,
  input  wire         en,
  output reg  [W-1:0] q
);
  always @(posedge clk)
    if (en) q <= q + 1'b1;
endmodule

module top (
  input  wire       clk,
  input  wire       en_async,
  output wire [3:0] count
);
  wire en;
  sync2 u_sync (.clk(clk), .d(en_async), .q(en));
  counter #(.W(4)) u_cnt (.clk(clk), .en(en), .q(count));
endmodule
