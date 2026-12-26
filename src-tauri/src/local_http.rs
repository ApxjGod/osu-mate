//! The little of HTTP that osu!mate's own servers need (the overlay, the phone page, songs on Linux, the
//! way back from osu!'s login): one request to a connection, headers only, and one answer.

use std::io::{self, Read, Write};
use std::net::TcpStream;
use std::time::Duration;

/// More than any browser sends.
const LONGEST: usize = 16 * 1024;
const END: &[u8] = b"\r\n\r\n";

pub struct Asked {
    pub method: String,
    pub path: String,
    /// what's after the question mark
    pub query: String,
    headers: Vec<(String, String)>,
}

impl Asked {
    /// Waits `patience` for a request and as long for whoever takes the answer. None if there's nothing
    /// that could be answered.
    pub fn read(stream: &mut TcpStream, patience: Duration) -> io::Result<Option<Asked>> {
        // on some systems it's like the listener it came from
        stream.set_nonblocking(false)?;
        stream.set_read_timeout(Some(patience))?;
        stream.set_write_timeout(Some(patience))?;
        let mut head = Vec::new();
        let mut piece = [0; 2048];
        let end = loop {
            match stream.read(&mut piece)? {
                0 => return Ok(None),
                n => head.extend_from_slice(&piece[..n]),
            }
            if let Some(end) = head.windows(END.len()).position(|four| four == END) {
                break end;
            }
            if head.len() > LONGEST {
                return Ok(None);
            }
        };
        Ok(Self::parse(&String::from_utf8_lossy(&head[..end])))
    }

    fn parse(head: &str) -> Option<Asked> {
        let (first, rest) = head.split_once("\r\n").unwrap_or((head, ""));
        let mut words = first.split(' ');
        let (method, address) = (words.next()?, words.next()?);
        let (path, query) = address.split_once('?').unwrap_or((address, ""));
        let headers = rest.lines().filter_map(|line| line.split_once(':')).map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_string()));
        Some(Asked { method: method.into(), path: path.into(), query: query.into(), headers: headers.collect() })
    }

    /// What the query says about a name.
    pub fn value(&self, name: &str) -> Option<String> {
        self.query.split('&').filter_map(|pair| pair.split_once('=')).find(|(known, _)| *known == name).map(|(_, value)| decoded(value))
    }
    /// By its name in small letters.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(known, _)| known == name).map(|(_, value)| value.as_str())
    }
    pub fn only_head(&self) -> bool {
        self.method == "HEAD"
    }
    /// Nothing here can be changed over HTTP.
    pub fn reads(&self) -> bool {
        self.method == "GET" || self.only_head()
    }
}

/// Text as a part of an address, with nothing in it that means something there.
pub fn encoded(text: &str) -> String {
    let safe = |byte: u8| byte.is_ascii_alphanumeric() || b"-._~".contains(&byte);
    text.bytes().map(|byte| if safe(byte) { char::from(byte).to_string() } else { format!("%{byte:02X}") }).collect()
}

/// And back. In what a browser sends a space can be a plus, too.
pub fn decoded(text: &str) -> String {
    let mut bytes = Vec::new();
    let mut rest = text.as_bytes();
    while let [byte, after @ ..] = rest {
        let code = after.get(..2).filter(|two| *byte == b'%' && two.iter().all(u8::is_ascii_hexdigit)).and_then(|two| u8::from_str_radix(std::str::from_utf8(two).ok()?, 16).ok());
        rest = if code.is_some() { &after[2..] } else { after };
        bytes.push(code.unwrap_or(if *byte == b'+' { b' ' } else { *byte }));
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

fn words(status: u16) -> &'static str {
    match status {
        200 => "OK",
        206 => "Partial Content",
        302 => "Found",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        421 => "Misdirected Request",
        503 => "Service Unavailable",
        _ => "-",
    }
}

pub struct Answer<'a> {
    stream: &'a mut TcpStream,
    only_head: bool,
    headers: String,
}

impl<'a> Answer<'a> {
    pub fn to(asked: &Asked, stream: &'a mut TcpStream) -> Self {
        let headers = "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n".to_string();
        Answer { stream, only_head: asked.only_head(), headers }
    }
    pub fn header(mut self, name: &str, value: &str) -> Self {
        self.headers += &format!("{name}: {value}\r\n");
        self
    }

    /// The beginning only; what comes then is up to the caller. False if nothing is to come.
    pub fn begin(self, status: u16, kind: &str) -> io::Result<Option<&'a mut TcpStream>> {
        write!(self.stream, "HTTP/1.1 {status} {}\r\nContent-Type: {kind}\r\n{}\r\n", words(status), self.headers)?;
        self.stream.flush()?;
        Ok((!self.only_head).then_some(self.stream))
    }
    pub fn send(self, status: u16, kind: &str, body: &[u8]) -> io::Result<()> {
        if let Some(stream) = self.header("Content-Length", &body.len().to_string()).begin(status, kind)? {
            stream.write_all(body)?;
            stream.flush()?;
        }
        Ok(())
    }
    pub fn refuse(self, status: u16) -> io::Result<()> {
        self.send(status, "text/plain", b"")
    }
}

/// For the tests of the servers: what comes back to a request, as its first line, all of its head,
/// and the rest.
#[cfg(test)]
pub fn ask(port: u16, first: &str, headers: &[(&str, &str)]) -> (String, String, Vec<u8>) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    let headers: String = headers.iter().map(|(name, value)| format!("{name}: {value}\r\n")).collect();
    write!(stream, "{first} HTTP/1.1\r\n{headers}\r\n").unwrap();
    let mut all = Vec::new();
    stream.read_to_end(&mut all).unwrap();
    let end = all.windows(END.len()).position(|four| four == END).expect("an answer");
    let head = String::from_utf8_lossy(&all[..end]).into_owned();
    (head.lines().next().unwrap().trim_start_matches("HTTP/1.1 ").into(), head, all.split_off(end + END.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_is_taken_apart() {
        let asked = Asked::parse("GET /a/b?x=1&y HTTP/1.1\r\nHost: here:80\r\nRange:bytes=1-2").unwrap();
        assert_eq!((asked.path.as_str(), asked.query.as_str(), asked.reads()), ("/a/b", "x=1&y", true));
        assert_eq!((asked.header("host"), asked.header("range"), asked.header("origin")), (Some("here:80"), Some("bytes=1-2"), None));
        assert_eq!([asked.value("x"), asked.value("y")], [Some("1".into()), None]);
        assert!(!Asked::parse("POST / HTTP/1.1").unwrap().reads());
        assert!(Asked::parse("nonsense").is_none());
    }

    #[test]
    fn text_in_addresses() {
        assert_eq!([encoded("https://a.b/c d"), encoded("ü&+-_~")], ["https%3A%2F%2Fa.b%2Fc%20d", "%C3%BC%26%2B-_~"]);
        assert_eq!([decoded("a%20b+c%2fd%zz%4"), decoded("%+1%"), decoded(&encoded("Ünï & 100%"))], ["a b c/d%zz%4", "% 1%", "Ünï & 100%"]);
    }
}
