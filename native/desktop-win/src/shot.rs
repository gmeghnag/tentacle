//! Capture (OD5): `PrintWindow(PW_RENDERFULLCONTENT)` into a 32-bit DIB, a box
//! downscale to `maxEdge`, and PNG via WIC.
//!
//! DRIFT from OD5's first choice: `Windows.Graphics.Capture` (`CreateForWindow`)
//! is not in this build — it needs a D3D11 device, a frame pool and a WinRT
//! `Direct3D11CaptureFramePool` lifetime on a COM apartment, and the PrintWindow
//! path is the OD5 *fallback* anyway. Consequence: a GPU-composited window
//! (some Electron/Chromium and video surfaces) can come back blank; every other
//! window is fine. Recorded in the task doc's drift notes and debt.
use std::ffi::c_void;
use std::mem::size_of;

use ::windows::core::Interface;
use ::windows::Win32::Graphics::Imaging::{
    IWICBitmapFrameEncode, IWICBitmapSource, CLSID_WICImagingFactory, GUID_ContainerFormatPng,
    GUID_WICPixelFormat32bppBGR, WICBitmapEncoderNoCache,
};
use ::windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, IStream, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
    STATFLAG_NONAME, STREAM_SEEK_SET,
};

use crate::fail::{Answer, Failure};
use crate::protocol;
use crate::sys::*;
use crate::win;

/// The largest edge the wire asked for, clamped to what the toolset can carry.
const MAX_EDGE_LIMIT: u32 = 4096;

pub struct Shot {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// One window's picture, as base64 PNG in the reply (`shot`).
pub fn capture(id: u64, max_edge: u32) -> Answer<Shot> {
    let hwnd = win::hwnd_of(id);
    if unsafe { IsIconic(hwnd) } != 0 {
        return Err(Failure::new(
            protocol::INTERNAL,
            "that window is minimized: restore it before taking a picture",
        ));
    }
    let bounds = win::bounds_of(id)
        .ok_or_else(|| Failure::new(protocol::NO_SUCH_WINDOW, "that window is gone"))?;
    let width = bounds.w.round().max(0.0) as i32;
    let height = bounds.h.round().max(0.0) as i32;
    if width <= 0 || height <= 0 {
        return Err(Failure::new(protocol::INTERNAL, "that window has no drawable area"));
    }
    let pixels = render(hwnd, width, height)?;
    let edge = max_edge.clamp(16, MAX_EDGE_LIMIT);
    let (small, out_width, out_height) = downscale(&pixels, width as u32, height as u32, edge);
    let png = encode_png(&small, out_width, out_height)?;
    Ok(Shot { png, width: out_width, height: out_height })
}

/// The window's own pixels, top-down BGRA, `width * height * 4` bytes.
fn render(hwnd: Hwnd, width: i32, height: i32) -> Answer<Vec<u8>> {
    let info = BitmapInfo {
        bmiHeader: BitmapInfoHeader {
            biSize: size_of::<BitmapInfoHeader>() as u32,
            biWidth: width,
            // Negative: a TOP-DOWN DIB, so row 0 is the top of the window.
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            biSizeImage: 0,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
        },
        bmiColors: [RgbQuad::default()],
    };
    unsafe {
        let screen = GetDC(std::ptr::null_mut());
        let dc = CreateCompatibleDC(screen);
        let mut bits: *mut c_void = std::ptr::null_mut();
        let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
        if dc.is_null() || bitmap.is_null() || bits.is_null() {
            if !bitmap.is_null() {
                DeleteObject(bitmap);
            }
            if !dc.is_null() {
                DeleteDC(dc);
            }
            ReleaseDC(std::ptr::null_mut(), screen);
            return Err(Failure::new(protocol::INTERNAL, "could not allocate the picture buffer"));
        }
        let previous = SelectObject(dc, bitmap);
        let painted = PrintWindow(hwnd, dc, PW_RENDERFULLCONTENT);
        SelectObject(dc, previous);
        let copied = if painted == 0 {
            None
        } else {
            let length = width as usize * height as usize * 4;
            let slice = std::slice::from_raw_parts(bits as *const u8, length);
            Some(slice.to_vec())
        };
        DeleteObject(bitmap);
        DeleteDC(dc);
        ReleaseDC(std::ptr::null_mut(), screen);
        match copied {
            Some(pixels) => Ok(pixels),
            None => Err(Failure::new(
                protocol::INTERNAL,
                "Windows would not render that window (a protected or GPU-composited surface)",
            )),
        }
    }
}

/// A box filter: exact pixel work, no interpolation artefacts, so a coordinate
/// the tool derives from the picture maps back the same way.
fn downscale(pixels: &[u8], width: u32, height: u32, max_edge: u32) -> (Vec<u8>, u32, u32) {
    let longest = width.max(height);
    if longest <= max_edge {
        return (pixels.to_vec(), width, height);
    }
    let factor = longest as f64 / max_edge as f64;
    let out_width = ((width as f64 / factor).round() as u32).max(1);
    let out_height = ((height as f64 / factor).round() as u32).max(1);
    let mut out = vec![0u8; out_width as usize * out_height as usize * 4];
    for y in 0..out_height {
        let y0 = (y as f64 * factor) as u32;
        let y1 = (((y + 1) as f64 * factor) as u32).min(height).max(y0 + 1);
        for x in 0..out_width {
            let x0 = (x as f64 * factor) as u32;
            let x1 = (((x + 1) as f64 * factor) as u32).min(width).max(x0 + 1);
            let mut totals = [0u32; 4];
            let mut count = 0u32;
            for source_y in y0..y1 {
                for source_x in x0..x1 {
                    let index = ((source_y * width + source_x) * 4) as usize;
                    for channel in 0..4 {
                        totals[channel] += pixels[index + channel] as u32;
                    }
                    count += 1;
                }
            }
            let target = ((y * out_width + x) * 4) as usize;
            let divisor = count.max(1);
            for channel in 0..4 {
                out[target + channel] = (totals[channel] / divisor) as u8;
            }
        }
    }
    (out, out_width, out_height)
}

/// BGRA → PNG through WIC (OD5's "PNG via WIC": the encoder ships with Windows,
/// so the helper stays one static exe with no image crate).
fn encode_png(pixels: &[u8], width: u32, height: u32) -> Answer<Vec<u8>> {
    unsafe {
        // Ignored: a thread that started with another mode keeps it, and COM is
        // already usable in both.
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
    let factory: ::windows::Win32::Graphics::Imaging::IWICImagingFactory = unsafe {
        CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)
    }
    .map_err(|error| Failure::new(protocol::INTERNAL, format!("no WIC factory: {error}")))?;
    let stride = width * 4;
    let bitmap = unsafe {
        factory.CreateBitmapFromMemory(
            width,
            height,
            &GUID_WICPixelFormat32bppBGR,
            stride,
            pixels,
        )
    }
    .map_err(|error| Failure::new(protocol::INTERNAL, format!("WIC refused the pixels: {error}")))?;
    let stream: IStream = unsafe {
        let raw = SHCreateMemStream(std::ptr::null(), 0);
        if raw.is_null() {
            return Err(Failure::new(protocol::INTERNAL, "could not create the picture stream"));
        }
        IStream::from_raw(raw)
    };
    let encoder = unsafe { factory.CreateEncoder(&GUID_ContainerFormatPng, std::ptr::null()) }
        .map_err(|error| Failure::new(protocol::INTERNAL, format!("no PNG encoder: {error}")))?;
    let mut frame: Option<IWICBitmapFrameEncode> = None;
    let mut options = None;
    unsafe {
        encoder
            .Initialize(&stream, WICBitmapEncoderNoCache)
            .and_then(|_| encoder.CreateNewFrame(&mut frame, &mut options))
            .map_err(|error| Failure::new(protocol::INTERNAL, format!("PNG setup failed: {error}")))?;
    }
    let frame = frame.ok_or_else(|| {
        Failure::new(protocol::INTERNAL, "the PNG encoder offered no frame")
    })?;
    let source: IWICBitmapSource = bitmap.cast().map_err(|error| {
        Failure::new(protocol::INTERNAL, format!("WIC bitmap cast failed: {error}"))
    })?;
    unsafe {
        frame
            .Initialize(options.as_ref())
            .and_then(|_| frame.SetSize(width, height))
            .and_then(|_| frame.WriteSource(&source, std::ptr::null()))
            .and_then(|_| frame.Commit())
            .and_then(|_| encoder.Commit())
            .map_err(|error| Failure::new(protocol::INTERNAL, format!("PNG encode failed: {error}")))?;
    }
    let mut stat = ::windows::Win32::System::Com::STATSTG::default();
    unsafe {
        if stream.Stat(&mut stat, STATFLAG_NONAME).is_err() {
            return Err(Failure::new(protocol::INTERNAL, "the picture stream has no size"));
        }
        if stream.Seek(0, STREAM_SEEK_SET, None).is_err() {
            return Err(Failure::new(protocol::INTERNAL, "the picture stream will not rewind"));
        }
    }
    let size = stat.cbSize as usize;
    if size == 0 {
        return Err(Failure::new(protocol::INTERNAL, "the PNG encoder produced nothing"));
    }
    let mut bytes = vec![0u8; size];
    let mut read: u32 = 0;
    let result = unsafe {
        stream.Read(bytes.as_mut_ptr() as *mut c_void, size as u32, Some(&mut read))
    };
    if result.is_err() {
        return Err(Failure::new(protocol::INTERNAL, "the picture stream will not read"));
    }
    bytes.truncate(read as usize);
    Ok(bytes)
}

/// base64 (RFC 4648, padded): the wire carries the picture as `data`.
pub fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0] as u32;
        let second = chunk.get(1).copied().unwrap_or(0) as u32;
        let third = chunk.get(2).copied().unwrap_or(0) as u32;
        let packed = (first << 16) | (second << 8) | third;
        out.push(ALPHABET[(packed >> 18) as usize & 0x3F] as char);
        out.push(ALPHABET[(packed >> 12) as usize & 0x3F] as char);
        out.push(if chunk.len() > 1 {
            ALPHABET[(packed >> 6) as usize & 0x3F] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHABET[packed as usize & 0x3F] as char
        } else {
            '='
        });
    }
    out
}
