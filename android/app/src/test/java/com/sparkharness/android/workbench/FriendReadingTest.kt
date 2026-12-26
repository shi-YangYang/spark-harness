package com.sparkharness.android.workbench

import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.snapshots.Snapshot
import com.sparkharness.android.ui.trackFriendReading
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class FriendReadingTest {
    @Test fun leavingAfterAGlimpseCancelsTheReceipt() = runTest {
        val receipts = mutableListOf<Long>()
        val visit = backgroundScope.launch { trackFriendReading(receipts::add) { 10L } }
        advanceTimeBy(82)
        visit.cancel()
        advanceTimeBy(500)
        assertTrue(receipts.isEmpty())
    }

    @Test fun anInterruptionOrADifferentRowRequiresANewFullInterval() = runTest {
        val receipts = mutableListOf<Long>()
        val visible = mutableStateOf<Long?>(10L)
        backgroundScope.launch { trackFriendReading(receipts::add) { visible.value } }
        advanceTimeBy(250)
        Snapshot.withMutableSnapshot { visible.value = null }
        advanceTimeBy(100)
        Snapshot.withMutableSnapshot { visible.value = 10L }
        advanceTimeBy(299)
        assertTrue(receipts.isEmpty())
        Snapshot.withMutableSnapshot { visible.value = 12L }
        advanceTimeBy(299)
        assertTrue(receipts.isEmpty())
        advanceTimeBy(1)
        runCurrent()
        assertEquals(listOf(12L), receipts)
        advanceTimeBy(1_000)
        assertEquals(listOf(12L), receipts)
    }
}
