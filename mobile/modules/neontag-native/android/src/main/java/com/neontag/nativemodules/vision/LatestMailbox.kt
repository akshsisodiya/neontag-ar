package com.neontag.nativemodules.vision

import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Passes the newest camera frame to the detector thread. At most one frame waits, and a newer one replaces it, so a slow
 * detector skips frames instead of falling behind, and a fast one starts at once instead of waiting for the camera.
 *
 * Three reusable slots: one being filled, one waiting, one being analysed. One producer and one consumer thread.
 */
class LatestMailbox<T : Any>(create: () -> T) {
  private val lock = ReentrantLock()
  private val changed = lock.newCondition()
  private val free = ArrayDeque(List(3) { create() })
  private var waiting: T? = null
  private var closed = false

  /** Producer: a slot to fill, to be given back with [publish] or [discard]. Null once closed. */
  fun acquire(): T? = lock.withLock { if (closed) null else free.removeLastOrNull() }

  fun publish(slot: T) =
      lock.withLock {
        waiting?.let { free.addLast(it) }
        waiting = slot
        changed.signalAll()
      }

  fun discard(slot: T) = lock.withLock { free.addLast(slot) }

  /** Consumer: waits for a frame, to be given back with [discard]. Null once closed. */
  fun take(): T? =
      lock.withLock {
        while (!closed && waiting == null) changed.awaitUninterruptibly()
        if (closed) return null
        waiting.also { waiting = null }
      }

  /** Forgets a waiting frame. */
  fun clear() =
      lock.withLock {
        waiting?.let { free.addLast(it) }
        waiting = null
      }

  fun close() =
      lock.withLock {
        closed = true
        changed.signalAll()
      }
}
