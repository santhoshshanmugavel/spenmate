@file:JvmName("Log")
package android.util

// Stub for JVM unit tests — replaces the real Android Log so classifier tests run on the JDK.
object Log {
    @JvmStatic fun d(tag: String, msg: String): Int = 0
    @JvmStatic fun w(tag: String, msg: String): Int = 0
    @JvmStatic fun e(tag: String, msg: String): Int = 0
    @JvmStatic fun i(tag: String, msg: String): Int = 0
    @JvmStatic fun v(tag: String, msg: String): Int = 0
}
