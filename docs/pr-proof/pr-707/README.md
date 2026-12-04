# Cinema failover proof

`shot-player.png` is the Cinema player at 430x932, captured from the local
release build in headless Chrome with synthetic agent data
(`?agent=1&hud=0`). It shows the player chrome and the Everglow source while
the stream is being prepared.

The behavior is covered by the headless Chrome test in
`react/tools/player.test.mjs`: an Everglow embed that loads but never starts
playback is replaced after 22 seconds, and the player reports Celestia as the
new source. The screenshot is the visual check; the test is the behavior
check.
