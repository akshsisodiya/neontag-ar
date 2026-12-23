package com.neontag.nativemodules.vision

import java.nio.ByteBuffer

/**
 * Hands results from the detector thread to the JS thread: only the newest one is kept, and JS is signalled once until it
 * has read (contract of onFrameReady / readFrame). Buffers are reused; nothing is allocated per frame.
 */
class ResultSlot(capacity: Int, private val signal: () -> Unit) {
  private var front: ByteBuffer = ByteBuffer.allocateDirect(capacity)
  private var back: ByteBuffer = ByteBuffer.allocateDirect(capacity)
  private var size = 0
  private var signalled = false

  /** Detector thread only: [write] fills the buffer and returns the byte count (0 = drop this result). */
  fun publish(write: (ByteBuffer) -> Int) {
    back.clear()
    val n = write(back)
    if (n <= 0) return
    val send: Boolean
    synchronized(this) {
      val filled = back
      back = front
      front = filled
      size = n
      send = !signalled
      signalled = true
    }
    if (send) signal()
  }

  /** JS thread: copies the unread result into [target]; 0 when there is none or it does not fit. */
  @Synchronized
  fun read(target: ByteBuffer): Int {
    signalled = false
    val n = size
    size = 0
    if (n == 0 || target.capacity() < n) return 0
    val src = front.duplicate()
    src.position(0)
    src.limit(n)
    val dst = target.duplicate()
    dst.position(0)
    dst.put(src)
    return n
  }

  /** Forgets an unread result (detection stopped or restarted). */
  @Synchronized
  fun clear() {
    size = 0
    signalled = false
  }
}
