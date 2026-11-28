; A file written by hand for the cases a PrusaSlicer profile for one tool
; does not produce: no ;LAYER_CHANGE comments, relative moves, firmware
; retraction, a tool change, an arc given by its radius and lowercase words.
G21
G90
M82
G92 E0
M104 S215
M106 S128
;TYPE:Wipe tower
;WIDTH:0.5
;HEIGHT:0.2
G1 Z0.2 F600
G1 X10 Y10 F6000
G1 X20 Y10 E1 F1200
G10
G1 X30 Y10 F9000
G11
;TYPE:Gap fill
G1 X30 Y20 E2 F1200
G2 X40 Y30 R10 E3
T1
M104 T1 S240
;TYPE:Ironing
g1 z0.4 f600
G91
G1 X5 E0.5 F1200
G1 Y5 E0.5
G90
M107
G1 X0 Y0 F9000
