# Pictures

The exercise pictures of Workout Log come from **Workout Guide**. They are generated into `ui/index.html` by `tools/pictures.mjs`;
neither the picture block there nor this file is edited by hand.

## Source

- Repository: https://github.com/bryllim/workout-guide
- Commit: `aac599224bb9780305239607ef98540b7e0ce389`
- Files: `packages/workout-guide/assets/<slug>/frame-1.svg` to `frame-3.svg`: 302 exercises, 3 pictures each, 906 files, 512 × 512, white line art for a dark background.

## Creators

- Bryl Lim (https://bryllim.com)
- The first picture of 76 exercises is a vector-traced adaptation of a drawing by Everkinetic (https://github.com/everkinetic/data, CC BY-SA 4.0). Its source file is in the table below.

## License

The pictures are licensed under **Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)**: https://creativecommons.org/licenses/by-sa/4.0/
They stay under CC BY-SA 4.0 in Workout Log: the picture block of `ui/index.html` is an adaptation of them and is shared under the same license.
The App shows a credit line under every picture.

## Changes made by CrewX

- Each SVG was simplified with svgo 3.3.5 (`floatPrecision: 0`, no multipass, the `viewBox` kept): path coordinates are rounded to whole numbers and the path commands are rewritten. The drawing is the same at the sizes the App shows. Nothing else was changed: no recoloring, cropping or redrawing.
- 903 of 906 files were simplified. 3 files svgo cannot read are used as they are in Workout Guide: `assets/rack-pull/frame-3.svg`, `assets/reverse-pec-deck/frame-2.svg`, `assets/standing-dumbbell-press/frame-2.svg`.
- The pictures are stored as text inside `ui/index.html` and shown through `blob:` URLs. Nothing is loaded from outside.
- Changes Workout Guide recorded for the adapted first pictures: "Rasterized on a transparent 512 × 512 canvas, recolored for monochrome display, and vector-traced."

## Pictures

| Slug | Exercise | Picture 1 adapted from (Everkinetic) |
|---|---|---|
| ab-wheel | Ab Wheel Rollout | https://github.com/everkinetic/data/blob/main/dist/svg/0285-tension.svg |
| active-hang | Active Hang | – |
| archer-push-up | Archer Push-up | – |
| arm-circles | Arm Circles | – |
| arnold-press | Arnold Press | – |
| assault-bike | Assault Bike | – |
| assisted-chin-up | Assisted Chin-up | – |
| assisted-dip | Assisted Dip | https://github.com/everkinetic/data/blob/main/dist/svg/0171-tension.svg |
| assisted-pistol-squat | Assisted Pistol Squat | – |
| assisted-pull-up | Assisted Pull-up | – |
| back-extension | Back Extension | https://github.com/everkinetic/data/blob/main/dist/svg/0103-tension.svg |
| band-pull-apart | Band Pull-Apart | – |
| banded-clamshell | Banded Clamshell | – |
| banded-dead-bug | Banded Dead Bug | – |
| banded-donkey-kick | Banded Donkey Kick | – |
| banded-face-pull | Banded Face Pull | – |
| banded-fire-hydrant | Banded Fire Hydrant | – |
| banded-frog-pump | Banded Frog Pump | – |
| banded-glute-bridge | Banded Glute Bridge | – |
| banded-hip-thrust | Banded Hip Thrust | – |
| banded-kickback | Banded Kickback | – |
| banded-lat-pulldown | Banded Lat Pulldown | – |
| banded-lateral-walk | Banded Lateral Walk | – |
| banded-monster-walk | Banded Monster Walk | – |
| banded-pallof-press | Banded Pallof Press | – |
| banded-row | Banded Row | – |
| banded-seated-hip-abduction | Banded Seated Hip Abduction | – |
| banded-squat | Banded Squat | – |
| banded-standing-hip-abduction | Banded Standing Hip Abduction | – |
| banded-woodchop | Banded Woodchop | – |
| barbell-glute-bridge | Barbell Glute Bridge | – |
| barbell-row | Barbell Row | https://github.com/everkinetic/data/blob/main/dist/svg/0026-tension.svg |
| battle-ropes | Battle Ropes | – |
| bear-crawl | Bear Crawl | – |
| bear-plank | Bear Plank | – |
| belt-squat | Belt Squat | – |
| bench-dip | Bench Dip | https://github.com/everkinetic/data/blob/main/dist/svg/0162-tension.svg |
| bench-press | Bench Press | https://github.com/everkinetic/data/blob/main/dist/svg/0042-tension.svg |
| bent-over-rear-delt-raise | Bent-Over Rear Delt Raise | – |
| bicep-curl | Bicep Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0224-tension.svg |
| bicycle-crunch | Bicycle Crunch | https://github.com/everkinetic/data/blob/main/dist/svg/0284-tension.svg |
| bird-dog | Bird Dog | – |
| bodyweight-squat | Bodyweight Squat | – |
| bulgarian-split-squat | Bulgarian Split Squat | – |
| burpee | Burpee | – |
| butterfly-stretch | Butterfly Stretch | – |
| cable-crunch | Cable Crunch | https://github.com/everkinetic/data/blob/main/dist/svg/0288-tension.svg |
| cable-curl | Cable Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0212-tension.svg |
| cable-fly | Cable Fly | https://github.com/everkinetic/data/blob/main/dist/svg/0048-tension.svg |
| cable-front-raise | Cable Front Raise | https://github.com/everkinetic/data/blob/main/dist/svg/0008-tension.svg |
| cable-kickback | Cable Kickback | https://github.com/everkinetic/data/blob/main/dist/svg/0112-tension.svg |
| cable-lateral-raise | Cable Lateral Raise | – |
| cable-pallof-hold | Cable Pallof Hold | – |
| cable-pull-through | Cable Pull-Through | – |
| cable-rear-delt-fly | Cable Rear Delt Fly | – |
| cable-standing-hip-abduction | Cable Standing Hip Abduction | – |
| cable-standing-hip-adduction | Cable Standing Hip Adduction | – |
| cable-woodchop | Cable Woodchop | – |
| calf-raise | Calf Raise | – |
| captains-chair-knee-raise | Captain's Chair Knee Raise | – |
| cat-cow-stretch | Cat-Cow Stretch | – |
| chair-dip | Chair Dip | – |
| chest-dip | Chest Dip | https://github.com/everkinetic/data/blob/main/dist/svg/0054-tension.svg |
| chest-supported-row | Chest Supported Row | – |
| childs-pose | Child's Pose | – |
| chin-up | Chin-up | https://github.com/everkinetic/data/blob/main/dist/svg/0090-tension.svg |
| clamshell | Clamshell | – |
| close-grip-bench-press | Close-Grip Bench Press | https://github.com/everkinetic/data/blob/main/dist/svg/0049-tension.svg |
| close-grip-lat-pulldown | Close-Grip Lat Pulldown | https://github.com/everkinetic/data/blob/main/dist/svg/0096-tension.svg |
| commando-pull-up | Commando Pull-up | – |
| concentration-curl | Concentration Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0220-tension.svg |
| copenhagen-plank | Copenhagen Plank | – |
| cossack-squat | Cossack Squat | – |
| crab-walk | Crab Walk | – |
| cross-body-shoulder-stretch | Cross-Body Shoulder Stretch | – |
| crunch | Crunch | https://github.com/everkinetic/data/blob/main/dist/svg/0291-tension.svg |
| curtsy-lunge | Curtsy Lunge | – |
| cycling | Cycling | – |
| dead-bug | Dead Bug | – |
| dead-hang | Dead Hang | – |
| deadlift | Deadlift | https://github.com/everkinetic/data/blob/main/dist/svg/0099-tension.svg |
| decline-bench-press | Decline Bench Press | https://github.com/everkinetic/data/blob/main/dist/svg/0051-tension.svg |
| decline-dumbbell-press | Decline Dumbbell Press | https://github.com/everkinetic/data/blob/main/dist/svg/0052-tension.svg |
| decline-push-up | Decline Push-up | – |
| decline-sit-up | Decline Sit-Up | – |
| deficit-reverse-lunge | Deficit Reverse Lunge | – |
| diamond-push-up | Diamond Push-up | – |
| dip | Dip | https://github.com/everkinetic/data/blob/main/dist/svg/0172-tension.svg |
| donkey-calf-raise | Donkey Calf Raise | https://github.com/everkinetic/data/blob/main/dist/svg/0275-tension.svg |
| donkey-kick | Donkey Kick | – |
| doorway-chest-stretch | Doorway Chest Stretch | – |
| doorway-row | Doorway Row | – |
| drag-curl | Drag Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0222-tension.svg |
| dragon-flag | Dragon Flag | – |
| dumbbell-bench-press | Dumbbell Bench Press | https://github.com/everkinetic/data/blob/main/dist/svg/0055-tension.svg |
| dumbbell-bent-over-row | Dumbbell Bent Over Row | – |
| dumbbell-curtsy-lunge | Dumbbell Curtsy Lunge | – |
| dumbbell-fly | Dumbbell Fly | https://github.com/everkinetic/data/blob/main/dist/svg/0056-tension.svg |
| dumbbell-glute-bridge | Dumbbell Glute Bridge | – |
| dumbbell-hip-thrust | Dumbbell Hip Thrust | – |
| dumbbell-lateral-lunge | Dumbbell Lateral Lunge | – |
| dumbbell-overhead-tricep-extension | Dumbbell Overhead Tricep Extension | https://github.com/everkinetic/data/blob/main/dist/svg/0194-tension.svg |
| dumbbell-romanian-deadlift | Dumbbell Romanian Deadlift | – |
| dumbbell-shrug | Dumbbell Shrug | https://github.com/everkinetic/data/blob/main/dist/svg/0005-tension.svg |
| dumbbell-side-bend | Dumbbell Side Bend | – |
| dumbbell-skull-crusher | Two Dumbbell Skullcrusher | https://github.com/everkinetic/data/blob/main/dist/svg/0181-tension.svg |
| dumbbell-sumo-deadlift | Dumbbell Sumo Deadlift | – |
| dumbbell-sumo-squat | Dumbbell Sumo Squat | – |
| elliptical | Elliptical | – |
| explosive-push-up | Explosive Push-up | – |
| ez-bar-curl | EZ-Bar Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0226-tension.svg |
| face-pull | Face Pull | – |
| farmer-carry | Farmer Carry | – |
| fast-feet | Fast Feet | – |
| feet-elevated-pike-push-up | Feet-Elevated Pike Push-up | – |
| fire-hydrant | Fire Hydrant | – |
| flutter-kick | Flutter Kick | – |
| forward-lunge | Forward Lunge | – |
| frog-pump | Frog Pump | – |
| front-foot-elevated-split-squat | Front-Foot Elevated Split Squat | – |
| front-raise | Front Raise | https://github.com/everkinetic/data/blob/main/dist/svg/0033-tension.svg |
| front-squat | Front Squat | https://github.com/everkinetic/data/blob/main/dist/svg/0138-tension.svg |
| glute-bridge | Glute Bridge | https://github.com/everkinetic/data/blob/main/dist/svg/0109-tension.svg |
| glute-bridge-march | Glute Bridge March | – |
| glute-focused-back-extension | Glute-Focused Back Extension | – |
| goblet-squat | Goblet Squat | – |
| good-morning | Good Morning | https://github.com/everkinetic/data/blob/main/dist/svg/0101-tension.svg |
| hack-squat | Hack Squat | https://github.com/everkinetic/data/blob/main/dist/svg/0123-tension.svg |
| half-burpee | Half Burpee | – |
| half-kneeling-pallof-press | Half-Kneeling Pallof Press | – |
| hammer-curl | Hammer Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0227-tension.svg |
| hamstring-stretch | Hamstring Stretch | – |
| handstand-push-up | Handstand Push-up | – |
| hanging-knee-raise | Hanging Knee Raise | – |
| hanging-leg-raise | Hanging Leg Raise | – |
| heel-elevated-goblet-squat | Heel-Elevated Goblet Squat | – |
| heel-tap | Heel Tap | – |
| high-knees | High Knees | – |
| hiking | Hiking | – |
| hindu-push-up | Hindu Push-up | – |
| hip-abduction-machine | Hip Abduction Machine | – |
| hip-adduction-machine | Hip Adduction Machine | – |
| hip-airplane | Hip Airplane | – |
| hip-thrust | Hip Thrust | – |
| hollow-body-hold | Hollow Body Hold | – |
| hollow-rock | Hollow Rock | – |
| inchworm | Inchworm | – |
| incline-bench-press | Incline Bench Press | https://github.com/everkinetic/data/blob/main/dist/svg/0043-tension.svg |
| incline-cable-fly | Incline Cable Fly | https://github.com/everkinetic/data/blob/main/dist/svg/0060-tension.svg |
| incline-dumbbell-curl | Incline Dumbbell Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0214-tension.svg |
| incline-dumbbell-press | Incline Dumbbell Press | https://github.com/everkinetic/data/blob/main/dist/svg/0061-tension.svg |
| incline-push-up | Incline Push-up | – |
| inverted-row | Inverted Row | https://github.com/everkinetic/data/blob/main/dist/svg/0086-tension.svg |
| jump-rope | Jump Rope | – |
| jump-squat | Jump Squat | – |
| jumping-jack | Jumping Jack | – |
| kettlebell-romanian-deadlift | Kettlebell Romanian Deadlift | – |
| kettlebell-swing | Kettlebell Swing | – |
| knee-push-up | Knee Push-up | – |
| kneeling-hip-flexor-stretch | Kneeling Hip Flexor Stretch | – |
| l-sit-hold | L-Sit Hold | – |
| l-sit-pull-up | L-Sit Pull-up | – |
| landmine-press | Landmine Press | – |
| landmine-romanian-deadlift | Landmine Romanian Deadlift | – |
| landmine-squat | Landmine Squat | – |
| lat-pulldown | Lat Pulldown | https://github.com/everkinetic/data/blob/main/dist/svg/0093-tension.svg |
| lateral-lunge | Lateral Lunge | – |
| lateral-raise | Lateral Raise | https://github.com/everkinetic/data/blob/main/dist/svg/0018-tension.svg |
| lateral-shuffle | Lateral Shuffle | – |
| leg-curl | Leg Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0117-tension.svg |
| leg-extension | Leg Extension | https://github.com/everkinetic/data/blob/main/dist/svg/0142-tension.svg |
| leg-press | Leg Press | https://github.com/everkinetic/data/blob/main/dist/svg/0127-tension.svg |
| leg-press-calf-raise | Leg Press Calf Raise | https://github.com/everkinetic/data/blob/main/dist/svg/0273-tension.svg |
| leg-swings-stretch | Leg Swings | – |
| lying-hamstring-walkout | Lying Hamstring Walkout | – |
| lying-leg-curl | Lying Leg Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0117-tension.svg |
| lying-leg-raise | Lying Leg Raise | – |
| machine-chest-press | Machine Chest Press | https://github.com/everkinetic/data/blob/main/dist/svg/0066-tension.svg |
| machine-glute-kickback | Machine Glute Kickback | – |
| machine-lateral-raise | Machine Lateral Raise | – |
| machine-row | Machine Row | – |
| machine-shoulder-press | Machine Shoulder Press | – |
| meadows-row | Meadows Row | – |
| mountain-climber | Mountain Climber | – |
| negative-pull-up | Negative Pull-up | – |
| neutral-grip-pull-up | Neutral-Grip Pull-up | https://github.com/everkinetic/data/blob/main/dist/svg/0090-tension.svg |
| nordic-hamstring-curl | Nordic Hamstring Curl | – |
| one-arm-dumbbell-row | One-Arm Dumbbell Row | – |
| overhead-press | Overhead Press | – |
| overhead-tricep-extension | Overhead Tricep Extension | – |
| pallof-press | Pallof Press | – |
| pec-deck | Pec Deck | – |
| pendlay-row | Pendlay Row | – |
| pike-push-up | Pike Push-up | – |
| pistol-squat | Pistol Squat | – |
| plank | Plank | – |
| plank-jack | Plank Jack | – |
| plank-shoulder-tap | Plank Shoulder Tap | – |
| plate-front-raise | Plate Front Raise | – |
| preacher-curl | Preacher Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0236-tension.svg |
| prone-t-raise | Prone T Raise | – |
| prone-y-raise | Prone Y Raise | – |
| pull-up | Pull-up | https://github.com/everkinetic/data/blob/main/dist/svg/0087-tension.svg |
| push-press | Push Press | – |
| push-up | Push-up | https://github.com/everkinetic/data/blob/main/dist/svg/0077-tension.svg |
| push-up-shoulder-tap | Push-up Shoulder Tap | – |
| rack-pull | Rack Pull | – |
| rear-delt-fly | Rear Delt Fly | – |
| reverse-crunch | Reverse Crunch | https://github.com/everkinetic/data/blob/main/dist/svg/0287-tension.svg |
| reverse-curl | Reverse Curl | – |
| reverse-hyperextension | Reverse Hyperextension | – |
| reverse-lunge | Reverse Lunge | https://github.com/everkinetic/data/blob/main/dist/svg/0129-tension.svg |
| reverse-pec-deck | Reverse Pec Deck | – |
| reverse-snow-angel | Reverse Snow Angel | – |
| romanian-deadlift | Romanian Deadlift | https://github.com/everkinetic/data/blob/main/dist/svg/0118-tension.svg |
| rope-hammer-curl | Rope Hammer Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0216-tension.svg |
| rope-tricep-pushdown | Rope Tricep Pushdown | https://github.com/everkinetic/data/blob/main/dist/svg/0206-tension.svg |
| rowing | Rowing | – |
| running | Running | – |
| russian-twist | Russian Twist | – |
| scapular-pull-up | Scapular Pull-up | – |
| scapular-push-up | Scapular Push-up | – |
| seal-jack | Seal Jack | – |
| seated-calf-raise | Seated Calf Raise | https://github.com/everkinetic/data/blob/main/dist/svg/0279-tension.svg |
| seated-dumbbell-press | Dumbbell Seated Shoulder Press | – |
| seated-forward-fold-stretch | Seated Forward Fold | – |
| seated-knee-tuck | Seated Knee Tuck | – |
| seated-leg-curl | Seated Leg Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0119-tension.svg |
| seated-row | Seated Cable Row | https://github.com/everkinetic/data/blob/main/dist/svg/0025-tension.svg |
| shrimp-squat | Shrimp Squat | – |
| shrug | Barbell Shrug | – |
| side-lying-hip-abduction | Side-Lying Hip Abduction | – |
| side-lying-leg-raise | Side-Lying Leg Raise | – |
| side-plank | Side Plank | https://github.com/everkinetic/data/blob/main/dist/svg/0113-tension.svg |
| side-plank-hip-dip | Side Plank Hip Dip | – |
| single-arm-cable-row | Single-Arm Cable Row | – |
| single-arm-dumbbell-tricep-extension | Single Arm Dumbbell Tricep Extension | – |
| single-dumbbell-skullcrusher | Single Dumbbell Skullcrusher | – |
| single-leg-box-squat | Single-Leg Box Squat | – |
| single-leg-calf-raise | Single-Leg Calf Raise | – |
| single-leg-glute-bridge | Single-Leg Glute Bridge | – |
| single-leg-romanian-deadlift | Single-Leg Romanian Deadlift | – |
| sissy-squat | Sissy Squat | – |
| skater-hop | Skater Hop | – |
| skater-squat | Skater Squat | – |
| skierg | SkiErg | – |
| skull-crusher | Skull Crusher | https://github.com/everkinetic/data/blob/main/dist/svg/0183-tension.svg |
| smith-machine-bench-press | Smith Machine Bench Press | https://github.com/everkinetic/data/blob/main/dist/svg/0078-tension.svg |
| smith-machine-bulgarian-split-squat | Smith Machine Bulgarian Split Squat | – |
| smith-machine-hip-thrust | Smith Machine Hip Thrust | – |
| smith-machine-reverse-lunge | Smith Machine Reverse Lunge | – |
| smith-machine-romanian-deadlift | Smith Machine Romanian Deadlift | – |
| smith-machine-split-squat | Smith Machine Split Squat | – |
| smith-machine-squat | Smith Machine Squat | https://github.com/everkinetic/data/blob/main/dist/svg/0124-tension.svg |
| spider-curl | Spider Curl | https://github.com/everkinetic/data/blob/main/dist/svg/0245-tension.svg |
| split-squat | Split Squat | – |
| sprawl | Sprawl | – |
| squat | Squat | https://github.com/everkinetic/data/blob/main/dist/svg/0122-tension.svg |
| squat-thrust | Squat Thrust | – |
| stability-ball-hamstring-curl | Stability Ball Hamstring Curl | – |
| stair-climber | Stair Climber | – |
| standing-calf-raise | Standing Calf Raise | https://github.com/everkinetic/data/blob/main/dist/svg/0282-tension.svg |
| standing-dumbbell-press | Standing Dumbbell Press | – |
| standing-quad-stretch | Standing Quad Stretch | – |
| step-down | Step-Down | – |
| step-up | Step-Up | https://github.com/everkinetic/data/blob/main/dist/svg/0137-tension.svg |
| straight-arm-pulldown | Straight-Arm Pulldown | https://github.com/everkinetic/data/blob/main/dist/svg/0092-tension.svg |
| sumo-deadlift | Sumo Deadlift | – |
| superman | Superman | – |
| superman-hold | Superman Hold | – |
| swimming | Swimming | – |
| t-bar-row | T-Bar Row | https://github.com/everkinetic/data/blob/main/dist/svg/0029-tension.svg |
| toe-touch | Toe Touch | – |
| torso-twist-stretch | Torso Twists | – |
| towel-hamstring-curl | Towel Hamstring Curl | – |
| towel-pull-up | Towel Pull-up | – |
| towel-row | Towel Row | – |
| trap-bar-deadlift | Trap Bar Deadlift | – |
| treadmill-incline-walk | Treadmill Incline Walk | – |
| tricep-kickback | Tricep Kickback | https://github.com/everkinetic/data/blob/main/dist/svg/0204-tension.svg |
| tricep-pushdown | Tricep Pushdown | https://github.com/everkinetic/data/blob/main/dist/svg/0205-tension.svg |
| typewriter-push-up | Typewriter Push-up | – |
| upright-row | Upright Row | https://github.com/everkinetic/data/blob/main/dist/svg/0014-tension.svg |
| v-up | V-Up | – |
| walking | Walking | – |
| walking-lunge | Walking Lunge | https://github.com/everkinetic/data/blob/main/dist/svg/0121-tension.svg |
| wall-calf-stretch | Wall Calf Stretch | – |
| wall-handstand-push-up | Wall Handstand Push-up | – |
| wall-push-up | Wall Push-up | – |
| wall-sit | Wall Sit | – |
| wall-walk | Wall Walk | – |
| weighted-chin-up | Weighted Chin-up | – |
| weighted-crunch | Weighted Crunch | – |
| weighted-dip | Weighted Dip | – |
| weighted-pull-up | Weighted Pull-up | – |
| weighted-push-up | Weighted Push-up | – |
| weighted-russian-twist | Weighted Russian Twist | – |
| wide-grip-lat-pulldown | Wide-Grip Lat Pulldown | – |
| wide-push-up | Wide Push-up | – |
| worlds-greatest-stretch | World's Greatest Stretch | – |
| wrist-curl | Wrist Curl | – |
| wrist-extension | Wrist Extension | – |
