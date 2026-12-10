package net.palpost.library.core.upload

/**
 * The largest file one upload session takes: `UploadSessionCreate.size_bytes.maximum` in the contract (2 GiB, ADR 0023 and
 * 0115). The generated Kotlin client carries no constraints, so the value is written here and `UploadLimitsTest` reads it back
 * from `contracts/openapi.yaml`: a contract that moves it fails the build until this follows.
 *
 * A picked file above it never enters a send: no read grant is kept, no material is created for it, and the reporter is told
 * the limit and what to do, instead of a material left without its file after the server refuses the session.
 */
object UploadLimits {
    const val MAX_FILE_BYTES: Long = 2_147_483_648L

    /** The limit in whole GiB, for the sentence that names it. */
    const val MAX_FILE_GIB: Int = 2

    /** Would the server refuse a file of this size? A size the provider did not tell (0 or less) is left to the server. */
    fun exceeds(sizeBytes: Long): Boolean = sizeBytes > MAX_FILE_BYTES
}
