# libero-tcl: project
# Creates the Libero project "blinky" from the files in this repository.
# Keep this script under version control and leave the project folder out of it;
# run it again to rebuild the project from scratch (the folder must not exist):
#   libero script:create_blinky.tcl
# liberoext-project: ../build/blinky/blinky.prjx

set root [file dirname [file normalize [info script]]]
set project_dir {/work/repo/build/blinky}

new_project \
    -name {blinky} \
    -location $project_dir \
    -family {PolarFire} \
    -die {MPF100T} \
    -package {FCVG484} \
    -speed {-1} \
    -part_range {IND} \
    -hdl {VHDL}

import_files -hdl_source {/work/repo/hdl/top.vhd}
import_files -sdc {/work/repo/constraint/timing.sdc}
import_files -fp_pdc {/work/repo/constraint/regions.pdc}
create_links -ndc {/work/repo/constraint/syn.ndc}
build_design_hierarchy
set_root -module {top::work}
organize_tool_files -tool {SYNTHESIZE} -file [file join $project_dir {constraint/timing.sdc}] -file {/work/repo/constraint/syn.ndc} -module {top::work} -input_type {constraint}
organize_tool_files -tool {PLACEROUTE} -file [file join $project_dir {constraint/timing.sdc}] -file [file join $project_dir {constraint/fp/regions.pdc}] -module {top::work} -input_type {constraint}
organize_tool_files -tool {VERIFYTIMING} -file [file join $project_dir {constraint/timing.sdc}] -module {top::work} -input_type {constraint}

save_project
