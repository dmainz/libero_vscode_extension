# Netlist objects Libero 2026.1 rejects for netlist/top.vm: a missing instance, the inst:PIN form,
# RTL names, a bus net without a bit, and a module instance used as a cell or for its pins.
create_clock -name {sysclk} -period 10 -waveform {0 5 } [ get_ports { clk } ]
set_false_path -to [get_pins {u_sync/s1:Q u_sync/s3/D}]
set_max_delay 5 -from [get_cells {u_cnt/count[*]}]
set_false_path -through [get_nets {u_sync/s1 count_c}]
set_false_path -from [get_cells {u_cnt}] -to [get_pins {u_cnt/en}]
