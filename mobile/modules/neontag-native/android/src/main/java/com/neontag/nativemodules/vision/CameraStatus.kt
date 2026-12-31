package com.neontag.nativemodules.vision

/**
 * What the app is told about the camera: answers startCamera() and sends onCameraState (docs/design/native-app.md,
 * "Camera"). No Android classes, so that it can be tested. Main thread only.
 */
class CameraStatus(private val emit: (state: String, error: VisionException?) -> Unit) {
  enum class State { OFF, STARTING, RUNNING, INTERRUPTED, FAILED }

  enum class Action {
    NONE,
    /** Open the camera again. */
    REBIND,
    /** Given up: [state] is FAILED, close the camera. */
    RELEASE,
  }

  var state = State.OFF
    private set

  private var pending: ((Result<CameraInfo>) -> Unit)? = null
  private var idleTicks = 0
  private var framesSeen = 0L
  private var rebound = false

  /** A new camera start; an unfinished one is cancelled. */
  fun start(done: (Result<CameraInfo>) -> Unit) {
    cancel()
    pending = done
    enter(State.STARTING)
  }

  fun stop() {
    cancel()
    enter(State.OFF)
  }

  /** Pictures arrive (again). */
  fun frames(info: CameraInfo) {
    when (state) {
      State.STARTING -> {
        enter(State.RUNNING)
        pending.also { pending = null }?.invoke(Result.success(info))
      }
      State.INTERRUPTED -> {
        enter(State.RUNNING)
        emit("running", null)
      }
      else -> Unit
    }
  }

  /** The system took the camera away; it is expected to come back. */
  fun lost() {
    if (state != State.RUNNING) return
    enter(State.INTERRUPTED)
    emit("interrupted", null)
  }

  fun fail(error: VisionException) {
    when (state) {
      State.STARTING -> {
        enter(State.FAILED)
        pending.also { pending = null }?.invoke(Result.failure(error))
      }
      State.RUNNING,
      State.INTERRUPTED -> {
        enter(State.FAILED)
        emit("failed", error)
      }
      else -> Unit
    }
  }

  /**
   * Once a second. [frames]: pictures received so far. [trouble]: the problem the camera reports at the moment and tries to
   * overcome by itself, such as another app using it.
   */
  fun tick(foreground: Boolean, frames: Long, trouble: VisionException?): Action {
    val moving = frames != framesSeen
    framesSeen = frames
    // In the background nothing is expected to arrive.
    if (!foreground) {
      idleTicks = 0
      return Action.NONE
    }
    if (moving && state == State.RUNNING) {
      idleTicks = 0
      rebound = false
      return Action.NONE
    }
    idleTicks++
    return when (state) {
      State.STARTING ->
          when {
            idleTicks < (if (trouble != null) TROUBLE_TICKS else START_TICKS) -> Action.NONE
            trouble != null || rebound -> giveUp(trouble)
            // Slow or stuck: once more before the player has to do it. The answer of start() goes on waiting.
            else -> rebind()
          }
      State.RUNNING ->
          if (idleTicks >= STALL_TICKS) {
            lost()
            rebind()
          } else Action.NONE
      State.INTERRUPTED ->
          when {
            // Another app has the camera: it comes back when that app is done.
            trouble != null -> Action.NONE.also { idleTicks = 0 }
            idleTicks < BACK_TICKS -> Action.NONE
            rebound -> giveUp(null)
            else -> rebind()
          }
      else -> Action.NONE
    }
  }

  private fun rebind(): Action {
    rebound = true
    idleTicks = 0
    return Action.REBIND
  }

  private fun giveUp(trouble: VisionException?): Action {
    fail(trouble ?: VisionException("unknown", "The camera does not deliver pictures."))
    return Action.RELEASE
  }

  private fun cancel() {
    pending.also { pending = null }?.invoke(Result.failure(VisionException("cancelled", "The camera start was replaced.")))
  }

  private fun enter(next: State) {
    state = next
    idleTicks = 0
    if (next == State.STARTING) rebound = false
  }

  companion object {
    /** Opening a camera takes about a second; the first time, on a slow phone that also loads the detector, more than ten. Counts twice. */
    const val START_TICKS = 20
    /** How long an interrupted camera may take to come back before it is opened again. */
    const val BACK_TICKS = 10
    /** Another app may be about to release the camera. */
    const val TROUBLE_TICKS = 3
    const val STALL_TICKS = 5
  }
}
