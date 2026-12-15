# Fixture in the style of the owner's user.sdc (project0).
create_clock -name {sysclk} -period 10 -waveform {0 5 } [ get_ports { clk } ]
