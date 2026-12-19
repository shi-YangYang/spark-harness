package com.sparkharness.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ReleaseVersionTest {
    @Test fun generatedVersionMatchesTheSelectedReleaseAndCode() {
        val name = BuildConfig.VERSION_NAME
        System.getenv("SPARK_RELEASE_VERSION")?.let { assertEquals(it, name) }
        val (major, minor, patch) = name.split('.').map { it.toInt() }
        assertEquals("$major.$minor.$patch", name)
        assertTrue(major in 0..2099 && minor in 0..999 && patch in 0..999)
        val input = System.getenv("SPARK_ANDROID_VERSION_CODE").orEmpty()
        val expected = if (input.isEmpty()) major * 1_000_000 + minor * 1_000 + patch + 1 else input.toInt()
        assertTrue(expected in 1..2_100_000_000)
        assertEquals(expected, BuildConfig.VERSION_CODE)
    }
}
