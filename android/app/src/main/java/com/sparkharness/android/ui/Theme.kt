package com.sparkharness.android.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sparkharness.android.R

internal val gutter = 20.dp
internal val space = 12.dp
internal val ink @Composable get() = MaterialTheme.colorScheme
internal val type @Composable get() = MaterialTheme.typography
internal val shape @Composable get() = MaterialTheme.shapes

private val day = lightColorScheme(
    primary = Color(0xFFB83E07), onPrimary = Color.White,
    primaryContainer = Color(0xFFFFE8D9), onPrimaryContainer = Color(0xFF923504),
    secondary = Color(0xFF625853), onSecondary = Color.White,
    secondaryContainer = Color(0xFFFCEADD), onSecondaryContainer = Color(0xFF8D3407),
    tertiary = Color(0xFF107653), tertiaryContainer = Color(0xFFE1F4EA), onTertiaryContainer = Color(0xFF0D6448),
    background = Color(0xFFFFFBF7), onBackground = Color(0xFF231F1D),
    surface = Color(0xFFFFFDFB), onSurface = Color(0xFF211F20),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color(0xFFF8F6F4),
    surfaceContainer = Color(0xFFF4F1EF), surfaceContainerHigh = Color(0xFFF0ECE9),
    surfaceContainerHighest = Color(0xFFEDE8E4), surfaceVariant = Color(0xFFF4F1EF),
    onSurfaceVariant = Color(0xFF696461), outline = Color(0xFF8A837E), outlineVariant = Color(0xFFE3DFDB),
    error = Color(0xFFB22F21), errorContainer = Color(0xFFFFECE6), onErrorContainer = Color(0xFF90291D),
    inverseSurface = Color(0xFF34302E), inverseOnSurface = Color(0xFFFFFBF7),
)
private val night = darkColorScheme(
    primary = Color(0xFFFFA16A), onPrimary = Color(0xFF421A02),
    primaryContainer = Color(0xFF522A16), onPrimaryContainer = Color(0xFFFFBE92),
    secondary = Color(0xFFD4C5BB), onSecondary = Color(0xFF302B28),
    secondaryContainer = Color(0xFF482D1D), onSecondaryContainer = Color(0xFFFFBB90),
    tertiary = Color(0xFF77D5AC), tertiaryContainer = Color(0xFF163D32), onTertiaryContainer = Color(0xFF97E3BE),
    background = Color(0xFF191715), onBackground = Color(0xFFFFFBF7),
    surface = Color(0xFF191817), onSurface = Color(0xFFF7F3F0),
    surfaceContainerLowest = Color(0xFF141312), surfaceContainerLow = Color(0xFF211F1D),
    surfaceContainer = Color(0xFF292725), surfaceContainerHigh = Color(0xFF32302D),
    surfaceContainerHighest = Color(0xFF3E3A37), surfaceVariant = Color(0xFF302D2B),
    onSurfaceVariant = Color(0xFFC2BBB5), outline = Color(0xFFA59E98), outlineVariant = Color(0xFF454140),
    error = Color(0xFFFFB4A7), errorContainer = Color(0xFF55231B), onErrorContainer = Color(0xFFFFCDC3),
    inverseSurface = Color(0xFFF7EEE7), inverseOnSurface = Color(0xFF262220),
)
private val fonts = Typography(
    headlineLarge = TextStyle(fontWeight = FontWeight.Bold, fontSize = 32.sp, lineHeight = 40.sp, letterSpacing = (-0.8).sp),
    headlineSmall = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 24.sp, lineHeight = 33.sp),
    titleLarge = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 20.sp, lineHeight = 28.sp),
    titleMedium = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, lineHeight = 24.sp),
    titleSmall = TextStyle(fontWeight = FontWeight.Medium, fontSize = 14.sp, lineHeight = 20.sp),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 25.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 22.sp),
    bodySmall = TextStyle(fontSize = 13.sp, lineHeight = 19.sp),
    labelLarge = TextStyle(fontWeight = FontWeight.Medium, fontSize = 15.sp, lineHeight = 21.sp),
    labelMedium = TextStyle(fontWeight = FontWeight.Medium, fontSize = 13.sp, lineHeight = 18.sp),
    labelSmall = TextStyle(fontWeight = FontWeight.Medium, fontSize = 12.sp, lineHeight = 17.sp),
)
private val corners = Shapes(
    extraSmall = RoundedCornerShape(6.dp), small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(15.dp), large = RoundedCornerShape(21.dp), extraLarge = RoundedCornerShape(28.dp),
)

internal fun windowTextScale(width: Dp) = if (width > 0.dp) (width / 400.dp).coerceAtMost(1f) else 1f

internal val textScale @Composable get() = with(LocalDensity.current) {
    windowTextScale(LocalWindowInfo.current.containerSize.width.toDp())
}

internal fun windowTypography(scale: Float): Typography {
    if (scale == 1f) return fonts
    // Scale sp, not Density: Android still applies the user's font preferences.
    fun TextStyle.scaled() = copy(
        fontSize = fontSize * scale, lineHeight = lineHeight * scale,
        letterSpacing = if (letterSpacing.isSp) letterSpacing * scale else letterSpacing,
    )
    return with(fonts) {
        copy(
            displayLarge = displayLarge.scaled(), displayMedium = displayMedium.scaled(), displaySmall = displaySmall.scaled(),
            headlineLarge = headlineLarge.scaled(), headlineMedium = headlineMedium.scaled(), headlineSmall = headlineSmall.scaled(),
            titleLarge = titleLarge.scaled(), titleMedium = titleMedium.scaled(), titleSmall = titleSmall.scaled(),
            bodyLarge = bodyLarge.scaled(), bodyMedium = bodyMedium.scaled(), bodySmall = bodySmall.scaled(),
            labelLarge = labelLarge.scaled(), labelMedium = labelMedium.scaled(), labelSmall = labelSmall.scaled(),
        )
    }
}

@Composable
internal fun SparkTheme(content: @Composable () -> Unit) {
    val scale = textScale
    val typography = remember(scale) { windowTypography(scale) }
    MaterialTheme(if (isSystemInDarkTheme()) night else day, corners, typography, content)
}

@Composable
internal fun Flame(size: Dp = 34.dp) {
    Image(painterResource(R.drawable.spark), contentDescription = null, modifier = Modifier.size(size))
}
