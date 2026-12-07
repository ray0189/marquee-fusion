//! Marquee Dolby Vision helper (WASM): rewrites one HEVC access unit at a time, using quietvoid's
//! `dolby_vision` crate (the library behind dovi_tool).
//!
//! Input: a length-prefixed HEVC sample (as stored in MKV/MP4). Output: the same sample with
//!  - enhancement-layer NAL units (type 63, profile 7) removed, and
//!  - the RPU (type 62) converted with dovi_tool's conversion `mode` (2 = profile 8.1), or removed (mode 255).
//! Everything else is copied byte for byte: the picture is never re-encoded.
//!
//! Plain C ABI, no wasm-bindgen: alloc / process / out_ptr / last_profile.

use dolby_vision::rpu::dovi_rpu::DoviRpu;

static mut OUT: Vec<u8> = Vec::new();
static mut PROFILE: i32 = -1;

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr`/`cap` must come from `alloc`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, cap: usize) {
    drop(Vec::from_raw_parts(ptr, 0, cap));
}

#[no_mangle]
pub extern "C" fn out_ptr() -> *const u8 {
    unsafe { (*std::ptr::addr_of!(OUT)).as_ptr() }
}

/// Dolby Vision profile of the last RPU seen (5, 7, 8, ...), -1 if none yet.
#[no_mangle]
pub extern "C" fn last_profile() -> i32 {
    unsafe { PROFILE }
}

/// Rewrite one sample. Returns the output length (read it at `out_ptr`), or -1 if the sample is malformed
/// (the caller then keeps the original bytes).
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn process(ptr: *const u8, len: usize, length_size: usize, mode: u8) -> i32 {
    let input = std::slice::from_raw_parts(ptr, len);
    match rewrite(input, length_size, mode) {
        Some((out, profile)) => {
            if let Some(p) = profile {
                PROFILE = p as i32;
            }
            let n = out.len() as i32;
            *std::ptr::addr_of_mut!(OUT) = out;
            n
        }
        None => -1,
    }
}

pub fn rewrite(input: &[u8], length_size: usize, mode: u8) -> Option<(Vec<u8>, Option<u8>)> {
    if !(1..=4).contains(&length_size) {
        return None;
    }
    let mut out = Vec::with_capacity(input.len());
    let mut profile = None;
    let mut i = 0;
    while i < input.len() {
        if i + length_size > input.len() {
            return None;
        }
        let mut n = 0usize;
        for b in &input[i..i + length_size] {
            n = (n << 8) | *b as usize;
        }
        let start = i + length_size;
        let end = start.checked_add(n)?;
        if end > input.len() || n < 2 {
            return None;
        }
        let nal = &input[start..end];
        let kind = (nal[0] >> 1) & 0x3f;
        let replacement: Option<Vec<u8>> = match kind {
            63 => None, // profile 7 enhancement layer
            62 => match DoviRpu::parse_unspec62_nalu(nal) {
                Ok(mut rpu) => {
                    profile = Some(rpu.dovi_profile);
                    if mode == 255 {
                        None
                    } else if mode == 0 {
                        Some(nal.to_vec())
                    } else if rpu.convert_with_mode(mode).is_ok() {
                        rpu.write_hevc_unspec62_nalu().ok()
                    } else {
                        Some(nal.to_vec())
                    }
                }
                Err(_) => Some(nal.to_vec()),
            },
            _ => Some(nal.to_vec()),
        };
        if let Some(bytes) = replacement {
            let l = bytes.len();
            for k in (0..length_size).rev() {
                out.push(((l >> (8 * k)) & 0xff) as u8);
            }
            out.extend_from_slice(&bytes);
        }
        i = end;
    }
    Some((out, profile))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(nals: &[&[u8]]) -> Vec<u8> {
        let mut v = Vec::new();
        for n in nals {
            v.extend_from_slice(&(n.len() as u32).to_be_bytes());
            v.extend_from_slice(n);
        }
        v
    }

    #[test]
    fn drops_enhancement_layer_and_keeps_picture() {
        let slice: &[u8] = &[0x02, 0x01, 0xaa, 0xbb];
        let el: &[u8] = &[0x7e, 0x01, 0x11, 0x22];
        let (out, profile) = rewrite(&sample(&[slice, el]), 4, 2).unwrap();
        assert_eq!(out, sample(&[slice]));
        assert_eq!(profile, None);
    }

    #[test]
    fn rejects_truncated_samples() {
        assert!(rewrite(&[0, 0, 0, 9, 0x02, 0x01], 4, 2).is_none());
    }
}
