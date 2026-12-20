package expo.modules.swudp

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException

/**
 * Minimal request/response UDP client for the Sky-Watcher motor protocol.
 * One command in flight at a time: send, wait for the first datagram back.
 */
class SwUdpModule : Module() {
  private var socket: DatagramSocket? = null
  private val lock = Mutex()
  private val buf = ByteArray(512)

  private fun openSocket(): DatagramSocket {
    socket?.let { if (!it.isClosed) return it }
    val s = DatagramSocket()
    // The mount's hotspot has no internet, so Android may make mobile data the default
    // network. Bind this socket to Wi-Fi so packets to 192.168.4.1 go out the right way.
    try {
      val ctx = appContext.reactContext
      val cm = ctx?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      @Suppress("DEPRECATION")
      val wifi = cm?.allNetworks?.firstOrNull {
        cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
      }
      wifi?.bindSocket(s)
    } catch (_: Exception) {
      // Fall back to default routing.
    }
    socket = s
    return s
  }

  private fun closeSocket() {
    try { socket?.close() } catch (_: Exception) {}
    socket = null
  }

  override fun definition() = ModuleDefinition {
    Name("SwUdp")

    // Returns the reply as text, or null on timeout.
    AsyncFunction("request") Coroutine { host: String, port: Int, payload: String, timeoutMs: Int ->
      lock.withLock {
        withContext(Dispatchers.IO) {
          val s = openSocket()
          // Drop any late reply from an earlier timed-out command.
          s.soTimeout = 1
          try {
            while (true) s.receive(DatagramPacket(buf, buf.size))
          } catch (_: SocketTimeoutException) {
          }
          val data = payload.toByteArray(Charsets.US_ASCII)
          s.send(DatagramPacket(data, data.size, InetAddress.getByName(host), port))
          s.soTimeout = timeoutMs.coerceAtLeast(10)
          try {
            val p = DatagramPacket(buf, buf.size)
            s.receive(p)
            String(p.data, 0, p.length, Charsets.US_ASCII)
          } catch (_: SocketTimeoutException) {
            null
          }
        }
      }
    }

    // Forget the socket, e.g. after switching Wi-Fi networks.
    AsyncFunction("reset") Coroutine { ->
      lock.withLock { closeSocket() }
    }

    OnDestroy { closeSocket() }
  }
}
