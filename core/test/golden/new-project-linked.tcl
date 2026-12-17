# libero-tcl: project
# Creates the Libero project "blinky" from the files in this repository.
# Keep this script under version control and leave the project folder out of it;
# run it again to rebuild the project from scratch (the folder must not exist):
#   libero script:create_blinky.tcl
# liberoext-project: build/blinky/blinky.prjx

set root [file dirname [file normalize [info script]]]
set project_dir [file join $root {build/blinky}]

new_project \
    -name {blinky} \
    -location $project_dir \
    -family {PolarFireSoC} \
    -die {MPFS250T} \
    -package {FCVG484} \
    -speed {STD} \
    -die_voltage {1.0} \
    -part_range {EXT} \
    -hdl {VERILOG}

create_links -hdl_source [file join $root {hdl/top.v}]
create_links -stimulus [file join $root {tb/top_tb.v}]
create_links -sdc [file join $root {constraint/timing.sdc}]
create_links -io_pdc [file join $root {constraint/io.pdc}]
create_links -net_fdc {/shared/ip/attrs.fdc}
build_design_hierarchy
set_root -module {top::work}
organize_tool_files -tool {SYNTHESIZE} -file [file join $root {constraint/timing.sdc}] -file {/shared/ip/attrs.fdc} -module {top::work} -input_type {constraint}
organize_tool_files -tool {PLACEROUTE} -file [file join $root {constraint/timing.sdc}] -file [file join $root {constraint/io.pdc}] -module {top::work} -input_type {constraint}
organize_tool_files -tool {VERIFYTIMING} -file [file join $root {constraint/timing.sdc}] -module {top::work} -input_type {constraint}

save_project
