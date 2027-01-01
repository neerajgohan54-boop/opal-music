extern crate alloc;

#[path = "../shared/json.rs"]
mod json;
mod api;
mod http;
mod party;
mod studio;
mod util;

fn main() {
    if let Err(error) = http::run(api::handle) {
        eprintln!("Opal server failed: {error}");
        std::process::exit(1);
    }
}
