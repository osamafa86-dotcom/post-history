// Pure Kotlin logic shared by the app and testable on the JVM: form validation, upload state.
plugins {
    alias(libs.plugins.kotlin.jvm)
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

// قائمة الأماكن (ADR 0126) تُضمَّن من ملف العقد نفسه وقت البناء، موردًا في هذه الوحدة يقرؤه التطبيق واختبارات JVM معًا
// (`PlaceDirectory.bundled()`)، فيعمل الإرسال الأول دون اتصال؛ ثم يتجدّد من `GET /places` (`PlacesStore`). لا نسخة في المستودع.
val bundlePlaces by tasks.registering(Sync::class) {
    description = "Copies contracts/places/palestine.json into the module's resources: the app's offline places snapshot."
    val snapshot = rootProject.layout.projectDirectory.file("../../contracts/places/palestine.json").asFile
    from(snapshot) { into("net/palpost/library/core/places") }
    into(layout.buildDirectory.dir("generated/places"))
    doFirst { check(snapshot.isFile) { "The places snapshot needs contracts/places/palestine.json (missing: $snapshot)." } }
}
sourceSets.main { resources.srcDir(bundlePlaces) }

dependencies {
    api(project(":api"))
    implementation(libs.tus.java.client)
    implementation(libs.kotlinx.coroutines.core)
    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.okhttp.mockwebserver)
}

tasks.test {
    useJUnit()
    // The shared conformance suite is read from the repository, never copied into this module.
    systemProperty("conformance.dir", rootProject.layout.projectDirectory.dir("../../tools/acceptance/form-conformance").asFile.absolutePath)
    systemProperty("conformance.out", layout.buildDirectory.dir("form-conformance").get().asFile.absolutePath)
    // UploadLimitsTest reads the upload size limit back from the contract; a changed contract runs it again.
    val contract = rootProject.layout.projectDirectory.file("../../contracts/openapi.yaml").asFile
    inputs.file(contract).withPathSensitivity(PathSensitivity.NONE).withPropertyName("contract")
    systemProperty("contract.openapi", contract.absolutePath)
    testLogging { events("failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
