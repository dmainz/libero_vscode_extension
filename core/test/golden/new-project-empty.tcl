# libero-tcl: project
# Creates the Libero project "empty" from the files in this repository.
# Keep this script under version control and leave the project folder out of it;
# run it again to rebuild the project from scratch (the folder must not exist):
#   libero script:create_empty.tcl
# liberoext-project: ../../elsewhere/empty/empty.prjx

set root [file dirname [file normalize [info script]]]
set project_dir {/elsewhere/empty}

new_project \
    -name {empty} \
    -location $project_dir \
    -family {RTG4} \
    -die {RT4G150} \
    -package {1657 CG} \
    -speed {STD} \
    -die_voltage {1.2} \
    -part_range {MIL} \
    -hdl {VERILOG}

save_project
