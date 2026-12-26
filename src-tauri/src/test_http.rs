//! A server for tests, in place of osu! and the others on the web.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};

/// Method, address, authorization and body in; status and JSON out.
pub type Route = dyn Fn(&str, &str, &str, &str) -> (u16, String) + Send + Sync;

/// Where it is; it answers one after the other for as long as the tests run.
pub fn mock(route: Box<Route>) -> String {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = server.local_addr().unwrap();
    std::thread::spawn(move || server.incoming().flatten().for_each(|caller| drop(answer(caller, &route))));
    format!("http://{address}")
}

fn answer(mut caller: TcpStream, route: &Route) -> std::io::Result<()> {
    let mut asked = BufReader::new(caller.try_clone()?);
    let mut first = String::new();
    asked.read_line(&mut first)?;
    let (mut authorization, mut length) = (String::new(), 0);
    loop {
        let mut line = String::new();
        asked.read_line(&mut line)?;
        let Some((name, value)) = line.split_once(':') else { break };
        match name.to_ascii_lowercase().as_str() {
            "authorization" => authorization = value.trim().to_string(),
            "content-length" => length = value.trim().parse().unwrap_or(0),
            _ => {}
        }
    }
    let mut body = Vec::new();
    asked.take(length).read_to_end(&mut body)?;
    let mut words = first.split(' ');
    let (method, address) = (words.next().unwrap_or_default(), words.next().unwrap_or_default());
    let (status, json) = route(method, address, &authorization, &String::from_utf8_lossy(&body));
    let length = json.len();
    write!(caller, "HTTP/1.1 {status} -\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {length}\r\n\r\n{json}")
}
