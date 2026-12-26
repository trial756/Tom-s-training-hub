# Glance makes action callbacks by reflection (Class.getDeclaredConstructor().newInstance()).
# Its own rule keeps the classes but not their constructors, and R8 full mode then removes
# the no-argument constructor: every water tap on the Play build failed with
# NoSuchMethodException (Dec 2026). Keep it. `verifyReleaseKeeps` checks it's still there.
-keepclassmembers class * implements androidx.glance.appwidget.action.ActionCallback {
    public <init>();
}
