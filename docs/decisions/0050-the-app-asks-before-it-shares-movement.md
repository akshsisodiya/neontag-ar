# ADR-0050: The native app asks by itself before it shares movement
- Status: Accepted; when a player without an answer is asked: changed by ADR-0052
- Date: 2026-12-29
- Decided by: engineering (#79, #98), under the owner's decision that a public place is the default (ADR-0044)

## Context
In a public place the players' phones share how they move, so that names appear on the right people. In browsers iPhones ask the player first. In an installed app neither
system asks: Android has no permission for these sensors at our speed, and Apple's page about the motion permission does not name the one we use
(`CMMotionManager`). An app that just reads and sends would share movement without anybody having been asked.

## Decision
- **The app asks its own question**, with the reason in the text (`MOTION_WHY`): "Share your movement?", *Allow* or *Don't allow*. It comes with the first tap on Ready or Start in a
  public place. The same choice is a card in the lobby and a switch in Settings. The back button is no answer: nothing goes on, and the next tap asks again.
- **Only a yes allows sharing.** Not asked yet counts as no. The answer is remembered, a no always wins over an old yes, and it can be changed at any time; a change to no
  works within a match too.
- **One rule for web and app:** `MotionSensorApi.askedByGame` marks a sensor whose question is asked by the game. `motionRefused()` then says no for everything but a yes. The check stays in
  `MovementLink`, where the data leaves the phone.
- **The sensor is not the answer.** `permission` is what the player said about sharing, `state` is whether readings arrive. Targets in practice may use the sensor without a yes: those
  readings stay on the phone.
- **Android sends its compass, iPhones send none for now.** The protocol already allows that. iPhone players may be confirmed by tap more often.

## Alternatives considered
- Asking only when sharing starts, in the countdown: a question over the camera picture at the worst moment.
- Counting "never asked" as allowed, as in browsers without a permission question: sends before anybody was asked.
- A field for the yes in the shared settings: the web app has no use for it. The app keeps it beside the settings.

## Consequences
- Who comes into a running match without having answered shares nothing and is confirmed by tap. The question comes in the next lobby.
- The match screen has to hand `motionRefused(services)` to the engine as `movementRefused`. Tests cover the rule and the sensor; the screen is a later step.
- The directions of the axes, the clocks and the recognition of people are not proven on real phones. AR check shows turn, tilt, roll and compass for that.
