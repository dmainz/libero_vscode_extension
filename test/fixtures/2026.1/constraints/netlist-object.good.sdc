# Netlist objects that exist in netlist/top.vm: primitive cells and pins (inst/PIN), nets by bit,
# wildcards across levels. Checked against Libero 2026.1's check_sdc_constraints (spike notes).
create_clock -name {sysclk} -period 10 -waveform {0 5 } [ get_ports { clk } ]
set_false_path -to [get_pins {u_sync/s1/D}]
set_max_delay 5 -from [get_cells {u_cnt/q[*]}] -to [get_pins u_sync/s2/D]
set_false_path -through [get_nets {u_sync/s1_Z count_c[*] u_cnt/q_c[1]}]
set_multicycle_path 2 -from [get_cells {*s1}]
set_false_path -to [get_pins -of_objects [get_cells {u_cnt/q[0]}]]
