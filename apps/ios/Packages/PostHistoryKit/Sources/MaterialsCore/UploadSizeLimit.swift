import PostHistoryAPI

/// حدّ الملف الواحد في جلسة رفع: `size_bytes.maximum` في `UploadSessionCreate` من العقد المولَّد (2 GiB، ADR 0023 و0115).
/// الملف الأكبر لا يدخل الإرسال ولا اللقطة البديلة: لا يُنسخ إلى التطبيق ولا تُنشأ له مادة، ويُقال للمراسل الحدّ وما العمل، بدل
/// مادة تبقى بلا ملف بعد أن يرفض الخادم جلستها.
public enum UploadSizeLimit {
    /// عقد بلا حدّ أعلى لا حدّ له هنا.
    public static let maxBytes: Int64 = UploadSessionCreate.sizeBytesRule.maximum.map { Int64($0) } ?? .max

    /// الحدّ بالـ GiB الكاملة، للجملة التي تسمّيه.
    public static var maxGiB: Int { Int(maxBytes >> 30) }

    /// هل يرفض الخادم ملفًا بهذا الحجم؟ الحجم المجهول (صفر أو أقل) يُترك للخادم ولا يُخمَّن.
    public static func exceeds(_ sizeBytes: Int64) -> Bool { sizeBytes > maxBytes }
}
