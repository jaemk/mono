//! Repaints the source's tiles. They color everything that a radar picks up,
//! so a clear sky is full of specks around each one; the page's have only what
//! is strong enough to be rain or snow, in colors that go with it.

use anyhow::{ensure, Context, Result};
use png::{BitDepth, ColorType, Decoder, Encoder, Limits, Transformations};
use std::collections::HashMap;
use std::io::Cursor;

/// The source's colors, each half a dBZ stronger than the one before. The
/// first is -32 dBZ. All of its images have this one table.
const SOURCE: [u32; 255] = [
    0x85718f, 0x85728f, 0x86738d, 0x87758b, 0x87768b, 0x887789, 0x897987, 0x897a87, 0x8a7b85,
    0x8b7d84, 0x8b7e84, 0x8c7f82, 0x8d8180, 0x8d8280, 0x8e837e, 0x8f847c, 0x8f857c, 0x90877b,
    0x918879, 0x918979, 0x928b77, 0x938d75, 0x969153, 0x989457, 0x9b975b, 0x9d9a60, 0xa09d64,
    0xa3a068, 0xa5a36d, 0xa8a671, 0xaaa976, 0xadac7a, 0xb0af7e, 0xb2b283, 0xb7b88c, 0xbabb90,
    0xbdbe94, 0xbfc199, 0xc2c49d, 0xc4c7a2, 0xc7caa6, 0xcacdaa, 0xccd0af, 0xd2d4b4, 0xcfd2b4,
    0xc9ccb4, 0xc6c9b4, 0xc3c7b4, 0xc0c4b4, 0xbdc1b4, 0xb9beb4, 0xb6bbb4, 0xb3b9b4, 0xb0b6b4,
    0xadb3b4, 0xaab0b4, 0xa4abb4, 0xa0a8b4, 0x9da5b4, 0x9aa2b4, 0x97a0b4, 0x949db4, 0x919ab4,
    0x949bb5, 0x9098b4, 0x8c95b3, 0x8892b2, 0x808cb0, 0x7c89af, 0x7886ae, 0x7483ac, 0x7080ab,
    0x6c7daa, 0x6779a9, 0x6376a8, 0x5f73a7, 0x5b70a6, 0x576da4, 0x4f67a2, 0x4b64a1, 0x4761a0,
    0x435e9f, 0x415b9e, 0x4361a2, 0x4568a6, 0x486faa, 0x4a76ae, 0x4d7db2, 0x4f84b6, 0x518bbb,
    0x5699c3, 0x599fc7, 0x5ba6cb, 0x5eadcf, 0x60b4d4, 0x62bbd8, 0x65c2dc, 0x67c9e0, 0x6ad0e4,
    0x6fd6e8, 0x68d6d7, 0x59d6b3, 0x52d6a2, 0x4bd690, 0x43d67e, 0x3cd66d, 0x35d65b, 0x11d518,
    0x11d117, 0x10cd17, 0x10c816, 0x10c416, 0x0fbc15, 0x0fb714, 0x0eb314, 0x0eaf13, 0x0eab13,
    0x0da612, 0x0da212, 0x0d9e11, 0x0c9911, 0x0c9510, 0x0c9110, 0x0b880f, 0x0b840e, 0x0a800e,
    0x0a7c0d, 0x0a770d, 0x09730c, 0x096f0c, 0x096b0b, 0x08660b, 0x08620a, 0x095e09, 0x327308,
    0x467d08, 0x5b8807, 0x6f9207, 0x849d06, 0x98a806, 0xadb205, 0xc1bd05, 0xd6c704, 0xead204,
    0xffe200, 0xffd800, 0xffd300, 0xffce00, 0xffc900, 0xffc400, 0xffc000, 0xffbb00, 0xffb600,
    0xffb100, 0xffac00, 0xffa700, 0xffa200, 0xff9900, 0xff9400, 0xff8f00, 0xff8a00, 0xff8500,
    0xff8000, 0xff0000, 0xf80000, 0xf10000, 0xea0000, 0xe30000, 0xd50000, 0xcd0000, 0xc60000,
    0xbf0000, 0xb80000, 0xb10000, 0xaa0000, 0xa30000, 0x9b0000, 0x940000, 0x8d0000, 0x7f0000,
    0x780000, 0x710000, 0xffffff, 0xfff5ff, 0xffeaff, 0xffdfff, 0xffd4ff, 0xffc9ff, 0xffbeff,
    0xffb3ff, 0xff9dff, 0xff92ff, 0xff75ff, 0xfc6bfd, 0xf960fa, 0xf656f7, 0xf34bf4, 0xf040f1,
    0xed36ef, 0xea2bec, 0xe720e9, 0xe10be3, 0xb200ff, 0xac00fc, 0xa400f7, 0x9b00f4, 0x9300ef,
    0x8800ea, 0x8300e8, 0x7900e2, 0x7200dd, 0x6900db, 0x05ecf0, 0x05ebf0, 0x05eaf0, 0x05dde0,
    0x05dce0, 0x05dbe0, 0x05cdd0, 0x05ccd0, 0x04bdc0, 0x04bcc0, 0x04bbc0, 0x04aeb0, 0x04adb0,
    0x049ea0, 0x049da0, 0x049ca0, 0x038e90, 0x038d90, 0x038c90, 0x037e80, 0x037d80, 0x036f70,
    0x036e70, 0x036d70, 0x025f60, 0x025e60, 0x024f50, 0x024e50, 0x024d50, 0x023f40, 0x023e40,
    0x023d40, 0x013030, 0x012f30, 0x012020, 0x011f20, 0x011e20, 0x3a67b5, 0x3a66b5, 0x3a65b5,
    0x3a64b5, 0x3a63b5, 0x3a62b5,
];

/// The page's colors at some strengths in dBZ, with those between them blended.
/// Anything weaker than the first is left out. The key in outside.html has the
/// same ones.
const PAGE: [(i32, [u8; 4]); 8] = [
    (10, [0x9f, 0xcb, 0xd3, 0x90]),
    (18, [0x5b, 0xb0, 0xa4, 0xd0]),
    (28, [0x2c, 0x8c, 0x58, 0xf0]),
    (35, [0xdf, 0xc6, 0x3c, 0xff]),
    (42, [0xe8, 0x96, 0x2b, 0xff]),
    (50, [0xd0, 0x3f, 0x2a, 0xff]),
    (60, [0x8c, 0x1b, 0x50, 0xff]),
    (70, [0x5c, 0x1a, 0x78, 0xff]),
];
const WEAKEST: i32 = PAGE[0].0;
const STRONGEST: i32 = PAGE[PAGE.len() - 1].0;

/// Pixels on a side.
const SIDE: u32 = 256;

lazy_static::lazy_static! {
    /// A tile's palette: nothing, then a color for each dBZ.
    static ref PALETTE: Vec<[u8; 4]> = std::iter::once([0; 4])
        .chain((WEAKEST..=STRONGEST).map(color))
        .collect();
    /// Where each of the source's colors is in the palette.
    static ref REPAINTED: HashMap<u32, u8> = (0..)
        .zip(SOURCE)
        .map(|(i, rgb)| {
            // rounded down to a whole dBZ
            let strength = (i - 64_i32).div_euclid(2).min(STRONGEST);
            (rgb, u8::try_from(strength - WEAKEST + 1).unwrap_or(0))
        })
        .collect();
}

fn color(strength: i32) -> [u8; 4] {
    let after = PAGE.partition_point(|(at, _)| *at <= strength);
    let (from, a) = PAGE[after.saturating_sub(1)];
    let (to, b) = PAGE[after.min(PAGE.len() - 1)];
    let along = f64::from(strength - from) / f64::from((to - from).max(1));
    std::array::from_fn(|i| {
        let (a, b) = (f64::from(a[i]), f64::from(b[i]));
        (a + (b - a) * along).round() as u8
    })
}

/// The page's tile for one of the source's. A color that isn't in the table is
/// an error: leaving it out would show rain as a clear sky.
pub fn repaint(tile: &[u8]) -> Result<Vec<u8>> {
    let limits = Limits { bytes: 1 << 20 };
    let mut decoder = Decoder::new_with_limits(Cursor::new(tile), limits);
    decoder.set_transformations(Transformations::normalize_to_color8() | Transformations::ALPHA);
    let mut reader = decoder.read_info()?;
    ensure!(reader.info().size() == (SIDE, SIDE), "not a tile");
    let mut pixels = vec![0; reader.output_buffer_size().context("too large")?];
    let info = reader.next_frame(&mut pixels)?;
    ensure!(info.color_type == ColorType::Rgba, "not in color");
    let repainted = pixels
        .as_chunks()
        .0
        .iter()
        .map(|&[r, g, b, a]| {
            if a == 0 {
                return Ok(0);
            }
            let rgb = u32::from_be_bytes([0, r, g, b]);
            let found = REPAINTED.get(&rgb).copied();
            found.with_context(|| format!("unknown color {rgb:06x}"))
        })
        .collect::<Result<Vec<_>>>()?;

    let mut out = Vec::new();
    let mut encoder = Encoder::new(&mut out, SIDE, SIDE);
    encoder.set_color(ColorType::Indexed);
    encoder.set_depth(BitDepth::Eight);
    encoder.set_palette(
        PALETTE
            .iter()
            .flat_map(|c| &c[..3])
            .copied()
            .collect::<Vec<_>>(),
    );
    encoder.set_trns(PALETTE.iter().map(|c| c[3]).collect::<Vec<_>>());
    let mut writer = encoder.write_header()?;
    writer.write_image_data(&repainted)?;
    writer.finish()?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tile with these colors along its top.
    fn source(colors: &[[u8; 4]], side: u32) -> Vec<u8> {
        let mut pixels = colors.concat();
        pixels.resize((side * side * 4) as usize, 0);
        let mut out = Vec::new();
        let mut encoder = Encoder::new(&mut out, side, side);
        encoder.set_color(ColorType::Rgba);
        encoder.set_depth(BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&pixels).unwrap();
        writer.finish().unwrap();
        out
    }

    fn pixels(tile: &[u8]) -> Vec<[u8; 4]> {
        let mut decoder = Decoder::new(Cursor::new(tile));
        decoder
            .set_transformations(Transformations::normalize_to_color8() | Transformations::ALPHA);
        let mut reader = decoder.read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut pixels).unwrap();
        pixels.as_chunks().0.to_vec()
    }

    #[test]
    fn test_only_rain_and_snow_are_painted() {
        let seen = [
            [0x90, 0x98, 0xb4, 0xff], // 0 dBZ
            [0x43, 0x61, 0xa2, 0xff], // 9.5
            [0x45, 0x68, 0xa6, 0xff], // 10
            [0x0b, 0x84, 0x0e, 0xff], // 30
            [0xf8, 0x00, 0x00, 0xff], // 50
            [0x3a, 0x62, 0xb5, 0xff], // 95
            [0xf8, 0x00, 0x00, 0x00],
        ];
        let painted = pixels(&repaint(&source(&seen, SIDE)).unwrap());
        assert_eq!(painted.len(), 256 * 256);
        let clear = [0; 4];
        assert_eq!(
            painted[..7],
            [
                clear,
                clear,
                color(10),
                color(30),
                color(50),
                color(70),
                clear
            ]
        );
        assert!(painted[7..].iter().all(|p| *p == clear));
    }

    #[test]
    fn test_colors_are_blended_between_the_pages() {
        for (at, painted) in PAGE {
            assert_eq!(color(at), painted, "{at}");
        }
        assert_eq!(color(46), [0xdc, 0x6b, 0x2b, 0xff]);
    }

    #[test]
    fn test_what_is_not_a_tile() {
        let red = [0xf8, 0x00, 0x00, 0xff];
        for (tile, why) in [
            (source(&[[1, 2, 3, 0xff]], SIDE), "unknown color 010203"),
            (source(&[red], 128), "not a tile"),
            (source(&[red], 4096), "not a tile"),
        ] {
            assert_eq!(repaint(&tile).unwrap_err().to_string(), why);
        }
        let whole = source(&[red], SIDE);
        assert!(repaint(&whole[..whole.len() / 2]).is_err());
        assert!(repaint(b"<html>").is_err());
    }
}
