//! Registers `DION.parse` as a native function in the isolate.
//!
//! Unlike an N-API addon, there is no stable ABI boundary and no serialization
//! here: the `FunctionTemplate` lives in the same process/isolate that runs the
//! user's JavaScript, and the callback builds the `v8::Object` directly (see
//! `parser.rs`).

use crate::parser::parse_struct_into_v8;

/// Native callback invoked when JS calls `DION.parse(text)`.
fn dion_parse_callback(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut retval: v8::ReturnValue,
) {
    let Some(arg0) = args.get(0).to_string(scope) else {
        throw_type_error(scope, "DION.parse expects a string");
        return;
    };
    let input = arg0.to_rust_string_lossy(scope);

    match parse_struct_into_v8(scope, &input) {
        Ok(obj) => retval.set(obj.into()),
        Err(err) => throw_type_error(scope, &err.0),
    }
}

fn throw_type_error(scope: &mut v8::PinScope, message: &str) {
    let msg = v8::String::new(scope, message).unwrap();
    let exception = v8::Exception::type_error(scope, msg);
    scope.throw_exception(exception);
}

/// Registers the global `DION` object, with its `parse` method, in the given context.
pub fn install_dion_global(scope: &v8::ContextScope<v8::HandleScope>) {
    let context = scope.get_current_context();
    let global = context.global(scope);

    let dion_obj = v8::Object::new(scope);

    let parse_key = v8::String::new(scope, "parse").unwrap();
    let parse_tmpl = v8::FunctionTemplate::new(scope, dion_parse_callback);
    let parse_fn = parse_tmpl.get_function(scope).unwrap();
    dion_obj.set(scope, parse_key.into(), parse_fn.into());

    let dion_key = v8::String::new(scope, "DION").unwrap();
    global.set(scope, dion_key.into(), dion_obj.into());
}
