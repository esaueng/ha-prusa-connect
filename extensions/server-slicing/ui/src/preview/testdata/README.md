# G-code the preview tests read

The tests in `src/preview/` read these files. The PrusaSlicer 2.9.6 command
line sliced each one on macOS, from the model beside it. It used the profiles
PrusaSlicer installs for the CORE One: printer `Prusa CORE One HF0.4 nozzle`,
print `0.20mm SPEED @COREONE HF0.4` and filament `Prusament PLA @COREONE
HF0.4`. `make-models.py` writes the two models.

| file                    | model                                                         | options beyond the profiles                                                  |
| ----------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `cube.gcode`            | `cube.stl`, a disc 12 mm across with a block on it, 2 mm tall | `--binary-gcode=0 --center 125,110`                                          |
| `cube.bgcode`           | `cube.stl`                                                    | `--binary-gcode --center 125,110`                                            |
| `cube-absolute-e.gcode` | `cube.stl`                                                    | the options below                                                            |
| `tee-supports.bgcode`   | `tee.stl`, a cap 44 mm wide on a stem 10 mm across            | `--binary-gcode --support-material --support-material-auto --center 125,110` |

`plate-objects.bgcode` is the project `src/plate/testdata/plate-objects.3mf`,
which the page writes in a test. It holds two cubes with their own infill, a
modifier with five walls, and a tee with supports and a support blocker under
its left arm. It was sliced as the module slices a project with a saved
profile. The three profiles above were saved with `--save coreone.ini`, with
`gcode_label_objects` set to `firmware` in that file. The slice then ran with
`--load coreone.ini --export-gcode --binary-gcode`.

`plate-paint.bgcode` is the project `src/plate/testdata/plate-paint.3mf`,
which the page writes in a test with its own brush. It holds two tees with
support on enforcers alone, and one of them is painted with a support enforcer
under its right arm. It holds two blocks, and one of them is painted with a
seam enforcer on the middle of its side at X 160. PrusaSlicer 2.9.2 sliced it
with its own default config, which `--save defaults.ini` writes, with
`gcode_label_objects` set to `firmware`. The slice ran with
`--load defaults.ini --export-gcode --binary-gcode`.

`cube-absolute-e.gcode` takes these options beyond the profiles:

```sh
--binary-gcode=0 --use-relative-e-distances=0 \
  --before-layer-gcode ";BEFORE_LAYER_CHANGE" \
  --skirts 1 --skirt-distance 2 --center 125,110
```

`hand-written.gcode` is not a slice: a person typed it. It holds what a
single-tool PrusaSlicer profile never writes: no `;LAYER_CHANGE` comments,
relative moves, firmware retraction, a tool change and an arc given by its
radius.

To slice one again, copy PrusaSlicer's `vendor` folder and `PrusaSlicer.ini`
into an empty folder and pass that folder to `--datadir`:

```sh
PrusaSlicer --datadir ./datadir \
  --printer-profile "Prusa CORE One HF0.4 nozzle" \
  --print-profile "0.20mm SPEED @COREONE HF0.4" \
  --material-profile "Prusament PLA @COREONE HF0.4" \
  --export-gcode --binary-gcode=0 --center 125,110 \
  --output cube.gcode cube.stl
```
