# Portable WASM and Sharp on real JPEGs

Generated 2026-12-28T05:25:55.985Z on linux x64, Intel(R) Core(TM) i5-8365U CPU @ 1.60GHz (8 logical CPUs). Node v24.11.1, Chromium 159.0.8154.112, Sharp 0.35.6, libvips 8.18.8, libwebp 1.6.0, sharp.concurrency() 1.

Checks: 232/232 passed.

## Summary

The bytes ratio is the median of portable divided by Sharp over cases where both met the target.

| Target | Width | Both met | Portable missed | Sharp missed | Same dimensions | Same quality chosen | Bytes ratio |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0.95 | native | 8/8 | 0 | 0 | 8/8 | 8/8 | 1.04x |
| 0.95 | 320 | 6/6 | 0 | 0 | 6/6 | 6/6 | 1.07x |
| 0.98 | native | 8/8 | 0 | 0 | 8/8 | 8/8 | 1.03x |
| 0.98 | 320 | 6/6 | 0 | 0 | 6/6 | 4/6 | 1.05x |

## Target SSIM 0.95

Paired cells are portable then Sharp. "miss" is a strict-mode error, with no fallback output.

| Image, width | Output size | Quality | Bytes | Byte difference | SSIM reported by engine |
| --- | --- | --- | --- | --- | --- |
| dogs-lawn native | 1024x768, 1024x768 | 50, 50 | 133030, 126560 | +5.1% | 0.9938, 0.9940 |
| dogs-lawn 320 | 320x240, 320x240 | 60, 60 | 13246, 11326 | +17.0% | 0.9576, 0.9534 |
| city-night native | 640x480, 640x480 | 50, 50 | 29386, 28380 | +3.5% | 0.9911, 0.9913 |
| city-night 320 | 320x240, 320x240 | 50, 50 | 8652, 8016 | +7.9% | 0.9802, 0.9798 |
| blueberries native | 615x409, 615x409 | 50, 50 | 18816, 17904 | +5.1% | 0.9905, 0.9907 |
| blueberries 320 | 320x213, 320x213 | 50, 50 | 6964, 6618 | +5.2% | 0.9745, 0.9742 |
| grace-hopper native | 512x600, 512x600 | 50, 50 | 23376, 22248 | +5.1% | 0.9705, 0.9708 |
| grace-hopper 320 | 320x375, 320x375 | 50, 50 | 10734, 9670 | +11.0% | 0.9567, 0.9566 |
| balloons-sky native | 500x333, 500x333 | 50, 50 | 6114, 6004 | +1.8% | 0.9845, 0.9865 |
| balloons-sky 320 | 320x213, 320x213 | 50, 50 | 3438, 3258 | +5.5% | 0.9763, 0.9777 |
| vulture-sky native | 400x400, 400x400 | 50, 50 | 2750, 2766 | -0.6% | 0.9852, 0.9869 |
| vulture-sky 320 | 320x320, 320x320 | 50, 50 | 2008, 1982 | +1.3% | 0.9834, 0.9845 |
| rhino-water native | 300x227, 300x227 | 50, 50 | 14670, 14042 | +4.5% | 0.9683, 0.9665 |
| rose native | 227x149, 227x149 | 50, 50 | 2568, 2534 | +1.3% | 0.9595, 0.9596 |

Independent quality at full output resolution, as SSIM / RGB PSNR in dB. Each output is scored against both engines' resized source.

| Image, width | Portable output, portable reference | Portable output, Sharp reference | Sharp output, portable reference | Sharp output, Sharp reference | The two references |
| --- | --- | --- | --- | --- | --- |
| dogs-lawn native | 0.9133 / 31.1 | 0.9133 / 31.1 | 0.9047 / 30.8 | 0.9047 / 30.8 | 1.0000 / inf |
| dogs-lawn 320 | 0.9062 / 31.4 | 0.8954 / 30.5 | 0.8645 / 29.7 | 0.8872 / 31.1 | 0.9806 / 35.7 |
| city-night native | 0.9564 / 32.9 | 0.9564 / 32.9 | 0.9529 / 32.7 | 0.9529 / 32.7 | 1.0000 / inf |
| city-night 320 | 0.9603 / 31.6 | 0.9547 / 30.7 | 0.9502 / 30.2 | 0.9566 / 31.5 | 0.9924 / 36.3 |
| blueberries native | 0.9052 / 33.7 | 0.9052 / 33.7 | 0.8992 / 33.5 | 0.8992 / 33.5 | 1.0000 / inf |
| blueberries 320 | 0.9153 / 32.2 | 0.9146 / 32.2 | 0.9124 / 31.9 | 0.9139 / 32.2 | 0.9979 / 45.0 |
| grace-hopper native | 0.8725 / 33.3 | 0.8725 / 33.3 | 0.8658 / 33.1 | 0.8658 / 33.1 | 1.0000 / inf |
| grace-hopper 320 | 0.8878 / 32.0 | 0.8856 / 31.2 | 0.8789 / 30.7 | 0.8844 / 32.1 | 0.9943 / 36.8 |
| balloons-sky native | 0.9651 / 35.8 | 0.9651 / 35.8 | 0.9639 / 35.6 | 0.9639 / 35.6 | 1.0000 / inf |
| balloons-sky 320 | 0.9615 / 33.3 | 0.9615 / 33.1 | 0.9579 / 32.7 | 0.9610 / 33.4 | 0.9959 / 41.9 |
| vulture-sky native | 0.9822 / 39.0 | 0.9822 / 39.0 | 0.9817 / 38.8 | 0.9817 / 38.8 | 1.0000 / inf |
| vulture-sky 320 | 0.9809 / 38.3 | 0.9811 / 38.1 | 0.9797 / 37.5 | 0.9809 / 38.1 | 0.9967 / 47.4 |
| rhino-water native | 0.9323 / 29.0 | 0.9323 / 29.0 | 0.9232 / 28.8 | 0.9232 / 28.8 | 1.0000 / inf |
| rose native | 0.9456 / 33.9 | 0.9456 / 33.9 | 0.9446 / 33.9 | 0.9446 / 33.9 | 1.0000 / inf |

## Target SSIM 0.98

Paired cells are portable then Sharp. "miss" is a strict-mode error, with no fallback output.

| Image, width | Output size | Quality | Bytes | Byte difference | SSIM reported by engine |
| --- | --- | --- | --- | --- | --- |
| dogs-lawn native | 1024x768, 1024x768 | 50, 50 | 133030, 126560 | +5.1% | 0.9938, 0.9940 |
| dogs-lawn 320 | 320x240, 320x240 | 80, 80 | 19804, 17816 | +11.2% | 0.9821, 0.9802 |
| city-night native | 640x480, 640x480 | 50, 50 | 29386, 28380 | +3.5% | 0.9911, 0.9913 |
| city-night 320 | 320x240, 320x240 | 50, 60 | 8652, 8972 | -3.6% | 0.9802, 0.9823 |
| blueberries native | 615x409, 615x409 | 50, 50 | 18816, 17904 | +5.1% | 0.9905, 0.9907 |
| blueberries 320 | 320x213, 320x213 | 70, 70 | 9060, 8630 | +5.0% | 0.9829, 0.9824 |
| grace-hopper native | 512x600, 512x600 | 70, 70 | 34118, 32966 | +3.5% | 0.9819, 0.9818 |
| grace-hopper 320 | 320x375, 320x375 | 90, 90 | 36664, 34754 | +5.5% | 0.9918, 0.9907 |
| balloons-sky native | 500x333, 500x333 | 50, 50 | 6114, 6004 | +1.8% | 0.9845, 0.9865 |
| balloons-sky 320 | 320x213, 320x213 | 70, 60 | 4324, 3658 | +18.2% | 0.9821, 0.9815 |
| vulture-sky native | 400x400, 400x400 | 50, 50 | 2750, 2766 | -0.6% | 0.9852, 0.9869 |
| vulture-sky 320 | 320x320, 320x320 | 50, 50 | 2008, 1982 | +1.3% | 0.9834, 0.9845 |
| rhino-water native | 300x227, 300x227 | 70, 70 | 18350, 17864 | +2.7% | 0.9806, 0.9803 |
| rose native | 227x149, 227x149 | 90, 90 | 6414, 6336 | +1.2% | 0.9909, 0.9905 |

Independent quality at full output resolution, as SSIM / RGB PSNR in dB. Each output is scored against both engines' resized source.

| Image, width | Portable output, portable reference | Portable output, Sharp reference | Sharp output, portable reference | Sharp output, Sharp reference | The two references |
| --- | --- | --- | --- | --- | --- |
| dogs-lawn native | 0.9133 / 31.1 | 0.9133 / 31.1 | 0.9047 / 30.8 | 0.9047 / 30.8 | 1.0000 / inf |
| dogs-lawn 320 | 0.9578 / 33.8 | 0.9421 / 32.1 | 0.9282 / 31.4 | 0.9490 / 33.5 | 0.9806 / 35.7 |
| city-night native | 0.9564 / 32.9 | 0.9564 / 32.9 | 0.9529 / 32.7 | 0.9529 / 32.7 | 1.0000 / inf |
| city-night 320 | 0.9603 / 31.6 | 0.9547 / 30.7 | 0.9564 / 30.6 | 0.9627 / 32.2 | 0.9924 / 36.3 |
| blueberries native | 0.9052 / 33.7 | 0.9052 / 33.7 | 0.8992 / 33.5 | 0.8992 / 33.5 | 1.0000 / inf |
| blueberries 320 | 0.9386 / 33.6 | 0.9376 / 33.5 | 0.9335 / 33.1 | 0.9351 / 33.5 | 0.9979 / 45.0 |
| grace-hopper native | 0.9171 / 35.0 | 0.9171 / 35.0 | 0.9131 / 34.8 | 0.9131 / 34.8 | 1.0000 / inf |
| grace-hopper 320 | 0.9761 / 37.7 | 0.9712 / 34.8 | 0.9674 / 34.3 | 0.9727 / 38.1 | 0.9943 / 36.8 |
| balloons-sky native | 0.9651 / 35.8 | 0.9651 / 35.8 | 0.9639 / 35.6 | 0.9639 / 35.6 | 1.0000 / inf |
| balloons-sky 320 | 0.9694 / 34.5 | 0.9692 / 34.2 | 0.9623 / 33.3 | 0.9655 / 34.0 | 0.9959 / 41.9 |
| vulture-sky native | 0.9822 / 39.0 | 0.9822 / 39.0 | 0.9817 / 38.8 | 0.9817 / 38.8 | 1.0000 / inf |
| vulture-sky 320 | 0.9809 / 38.3 | 0.9811 / 38.1 | 0.9797 / 37.5 | 0.9809 / 38.1 | 0.9967 / 47.4 |
| rhino-water native | 0.9579 / 30.3 | 0.9579 / 30.3 | 0.9538 / 30.2 | 0.9538 / 30.2 | 1.0000 / inf |
| rose native | 0.9870 / 40.3 | 0.9870 / 40.3 | 0.9862 / 40.2 | 0.9862 / 40.2 | 1.0000 / inf |

## Latency

Milliseconds for a complete five-quality search: median (min-max) of 3 sequential runs after one discarded run. The target does not change the work done, so each image and width is timed once.

| Image, width | Portable, new worker per call | Portable, reused worker | Sharp in Node | New worker / Sharp | Reused worker / Sharp |
| --- | --- | --- | --- | --- | --- |
| dogs-lawn native | 1335 (1329-1347) | 1093 (1085-1096) | 914 (900-932) | 1.5x | 1.2x |
| dogs-lawn 320 | 393 (391-408) | 296 (291-300) | 191 (189-193) | 2.1x | 1.5x |
| city-night native | 546 (539-553) | 480 (446-491) | 363 (361-385) | 1.5x | 1.3x |
| city-night 320 | 364 (363-366) | 261 (258-265) | 175 (171-177) | 2.1x | 1.5x |
| blueberries native | 492 (483-500) | 418 (404-420) | 307 (296-307) | 1.6x | 1.4x |
| blueberries 320 | 328 (328-331) | 237 (236-245) | 164 (162-180) | 2.0x | 1.4x |
| grace-hopper native | 671 (628-676) | 553 (546-556) | 400 (397-425) | 1.7x | 1.4x |
| grace-hopper 320 | 475 (473-488) | 369 (368-374) | 248 (248-249) | 1.9x | 1.5x |
| balloons-sky native | 387 (381-395) | 288 (288-292) | 212 (211-213) | 1.8x | 1.4x |
| balloons-sky 320 | 335 (324-338) | 231 (224-239) | 151 (148-173) | 2.2x | 1.5x |
| vulture-sky native | 448 (440-457) | 343 (341-346) | 245 (239-247) | 1.8x | 1.4x |
| vulture-sky 320 | 472 (463-487) | 332 (329-335) | 232 (202-241) | 2.0x | 1.4x |
| rhino-water native | 359 (352-366) | 254 (252-257) | 193 (192-193) | 1.9x | 1.3x |
| rose native | 161 (157-165) | 75 (72-75) | 97 (97-101) | 1.7x | 0.8x |

## Rejected inputs

These never enter the tables above. Every rejection happened before a worker was created.

| Image | Input bytes | Code | Sharp can decode it | Content |
| --- | --- | --- | --- | --- |
| larch-exif | 364007 | UNSUPPORTED_JPEG_METADATA | yes | Baseline photo with EXIF, 960x640 |
| rocket-icc | 112525 | UNSUPPORTED_JPEG_METADATA | yes | Baseline photo with an ICC profile, 640x427 |
| cmyk-exif | 29364 | UNSUPPORTED_JPEG_METADATA | yes | CMYK sample; its EXIF segment comes first, so metadata is the reported reason, 100x100 |
| jungle-progressive | 190607 | UNSUPPORTED_JPEG_ENCODING | yes | Progressive photo, 1024x768 |
| hopper-gray | 5353 | UNSUPPORTED_JPEG_COLOR | yes | Grayscale portrait, 128x128 |
| retina-large | 269564 | OVERSIZED_JPEG | yes | Baseline photo above the 1 MP cap, 1411x1411 |
| truncated | 400 | MALFORMED_JPEG | no | File cut off inside its headers, 400 bytes |
