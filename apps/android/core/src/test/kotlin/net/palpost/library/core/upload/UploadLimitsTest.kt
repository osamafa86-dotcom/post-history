package net.palpost.library.core.upload

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class UploadLimitsTest {
    @Test fun `the limit is the contract's maximum for one upload session`() {
        val contract = File(System.getProperty("contract.openapi")).readText()
        val schema = contract.substringAfter("\n    UploadSessionCreate:\n").substringBefore("\n    UploadSession")
        val maximum = Regex("""size_bytes:\s*\n(?:\s+[^\n]*\n)*?\s+maximum:\s*(\d+)""").find(schema)?.groupValues?.get(1)
        assertNotNull("size_bytes.maximum in UploadSessionCreate", maximum)
        assertEquals(maximum!!.toLong(), UploadLimits.MAX_FILE_BYTES)
        assertEquals(UploadLimits.MAX_FILE_BYTES, UploadLimits.MAX_FILE_GIB.toLong() shl 30)
    }

    @Test fun `a file over the limit is refused at the pick and one at the limit is not`() {
        assertFalse(UploadLimits.exceeds(UploadLimits.MAX_FILE_BYTES))
        assertTrue(UploadLimits.exceeds(UploadLimits.MAX_FILE_BYTES + 1))
        assertTrue(UploadLimits.exceeds(4L shl 30))
        // A provider that does not report a size: the server judges, the pick does not guess.
        assertFalse(UploadLimits.exceeds(0))
        assertFalse(UploadLimits.exceeds(-1))
    }
}
