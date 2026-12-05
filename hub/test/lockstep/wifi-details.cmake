# Load with -DCMAKE_PROJECT_hsn_firmware_INCLUDE=<absolute path to this file>.
# Register the hub-owned D151 cases after firmware has defined its lockstep test support.
function(hsn_add_wifi_details_lockstep)
  find_program(HSN_BUN REQUIRED NAMES bun)
  add_executable(hsn_wifi_details_lockstep "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/wifi-details.cpp")
  target_compile_features(hsn_wifi_details_lockstep PRIVATE cxx_std_17)
  target_compile_options(hsn_wifi_details_lockstep PRIVATE -fno-rtti)
  target_compile_definitions(hsn_wifi_details_lockstep PRIVATE HSN_LOCKSTEP=1 HSN_BUN="${HSN_BUN}"
    HSN_HUB_MAIN="${CMAKE_CURRENT_FUNCTION_LIST_DIR}/wifi-details-hub.ts")
  target_include_directories(hsn_wifi_details_lockstep PRIVATE
    "${PROJECT_SOURCE_DIR}/tests/system_roles" "${PROJECT_SOURCE_DIR}/tests/lockstep")
  target_link_libraries(hsn_wifi_details_lockstep PRIVATE hsn_test_support hsn_role_sensor hsn_role_siren
    hsn_role_gateway hsn_host)
  hsn_warnings(hsn_wifi_details_lockstep)
  hsn_sanitizers(hsn_wifi_details_lockstep)
  add_test(NAME hsn_wifi_details_lockstep COMMAND hsn_wifi_details_lockstep)
  set_tests_properties(hsn_wifi_details_lockstep PROPERTIES LABELS lockstep)
endfunction()

cmake_language(DEFER CALL hsn_add_wifi_details_lockstep)
